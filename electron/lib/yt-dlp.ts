import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { MAX_BITRATE_KBPS, type AudioQuality } from '../../src/lib/audio-quality.ts';
import { managedYtDlp, ytDlpCommand } from './yt-dlp-install.ts';

const execFileAsync = promisify(execFile);
const MAX_COOKIE_FILE_BYTES = 1024 * 1024;
const LEGACY_PLAYER_ERROR = /addOnDisposeCallback is not a function/i;
const COOKIE_LOAD_ERROR = /failed to (?:load|extract) (?:browser )?cookies|could not (?:copy|find|read) .*cookie database|file is not a database|unable to open database file|failed to decrypt .*cookies/i;

export class YoutubeCookiesError extends Error {}

/** Last ERROR line from yt-dlp output, with URLs stripped so signed links aren't shown. */
export function ytDlpErrorDetail(stderr: string): string {
    const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const line = [...lines].reverse().find((item) => /^ERROR:/i.test(item)) ?? lines.at(-1) ?? '';
    return line.replace(/https?:\/\/\S+/gi, '[url]').replace(/\s+/g, ' ').slice(0, 240);
}

function downloaderEnvironment(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    const home = homedir();
    const windows = process.platform === 'win32';
    const pathKey = windows ? Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'Path' : 'PATH';
    // GUI launches can miss the directories that the user's shell adds to PATH.
    const userBins = windows ? [
        join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links'),
        join(env.SCOOP || join(home, 'scoop'), 'shims'),
    ] : [join(home, '.local', 'bin')];
    const systemBins = windows ? [
        join(env.ChocolateyInstall || join(env.ProgramData || 'C:\\ProgramData', 'chocolatey'), 'bin'),
        join(env.SystemRoot || 'C:\\Windows', 'System32'),
    ] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    const inherited = (env[pathKey] ?? '').split(delimiter);
    const missingUserBins = userBins.filter((bin) => !inherited.some((entry) =>
        windows ? entry.toLowerCase() === bin.toLowerCase() : entry === bin,
    ));
    env[pathKey] = [...new Set([...missingUserBins, ...inherited, ...systemBins].filter(isAbsolute))].join(delimiter);
    return env;
}

export async function readYoutubeCookies(path: string): Promise<string> {
    let contents: string;
    try {
        if (!isAbsolute(path)) throw new Error();
        const info = await stat(path);
        if (!info.isFile() || info.size > MAX_COOKIE_FILE_BYTES) throw new Error();
        contents = await readFile(path, 'utf8');
    } catch {
        throw new YoutubeCookiesError('Could not read the YouTube cookies file. Choose it again in Settings.');
    }

    const [header, ...lines] = contents.split(/\r?\n/);
    if (header !== '# Netscape HTTP Cookie File' && header !== '# HTTP Cookie File') {
        throw new YoutubeCookiesError('Choose a Netscape-format cookies.txt file.');
    }
    const cookies = lines.filter((line) => {
        const fields = line.replace(/^#HttpOnly_/, '').split('\t');
        return fields.length === 7 && /^(?:\.?youtube\.com|\.?[\w.-]+\.youtube\.com)$/i.test(fields[0]);
    });
    if (!cookies.length) throw new YoutubeCookiesError('The selected file contains no YouTube cookies.');
    return [header, ...cookies, ''].join('\n');
}

export async function downloadWithYtDlp(
    videoId: string,
    quality: AudioQuality,
    source: { cookiesFile: string | null; browserProfile?: string },
): Promise<Buffer> {
    const { cookiesFile, browserProfile } = source;
    if (!/^[\w-]{11}$/.test(videoId)) throw new Error('Invalid YouTube video ID.');

    const temp = await mkdtemp(join(tmpdir(), 'zeta-youtube-'));
    try {
        const baseArgs = [
            '--ignore-config', '--no-playlist', '--no-progress', '--js-runtimes', 'node',
            '--socket-timeout', '8', '--retries', '1', '--extractor-retries', '1',
            '--format', 'bestaudio[ext=m4a][protocol=https]',
            '--format-sort-force',
            '--format-sort', quality === 'best' ? 'abr' : `abr:${MAX_BITRATE_KBPS[quality]}`,
            '--output', '-',
        ];
        if (browserProfile) {
            baseArgs.push('--cookies-from-browser', browserProfile, '--no-plugin-dirs');
        } else if (cookiesFile) {
            // yt-dlp can write refreshed cookies back to its input. Give each
            // download its own copy and keep unrelated browser cookies out.
            const cookies = await readYoutubeCookies(cookiesFile);
            const privateCopy = join(temp, 'cookies.txt');
            await writeFile(privateCopy, cookies, { mode: 0o600 });
            baseArgs.push('--cookies', privateCopy);
        }

        let executable = await managedYtDlp(false) ?? ytDlpCommand;
        const url = `https://www.youtube.com/watch?v=${videoId}`;
        const options = {
            cwd: temp,
            env: downloaderEnvironment(),
            encoding: 'buffer' as const,
            maxBuffer: 128 * 1024 * 1024,
            timeout: 90_000,
            windowsHide: true,
        };
        const downloadAudio = async (extraArgs: string[] = []) => {
            const run = (components: string[]) =>
                execFileAsync(executable, [...baseArgs, ...components, ...extraArgs, '--', url], options);
            try {
                return await run(['--remote-components', 'ejs:github']);
            } catch (error) {
                // Older system installations may predate remote challenge solvers.
                const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
                if (!/no such option: --remote-components|unrecognized arguments:.*--remote-components/i.test(stderr)) throw error;
                return run([]);
            }
        };
        const first = downloadAudio().catch(async (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT' || executable !== ytDlpCommand) throw error;
            const installed = await managedYtDlp();
            if (!installed) throw error;
            executable = installed;
            return downloadAudio();
        });
        const download = first.catch((error: NodeJS.ErrnoException & { stderr?: Buffer; killed?: boolean }) => {
            if (error.killed || !LEGACY_PLAYER_ERROR.test(error.stderr?.toString() ?? '')) throw error;
            // yt-dlp 2026.11.23 switched player JS variants to fix this solver crash.
            // Apply the same switch on older versions, retaining the selected cookies.
            return downloadAudio(['--extractor-args', 'youtube:player_js_variant=tv']);
        });
        const { stdout } = await download.catch((error: NodeJS.ErrnoException & { stderr?: Buffer; killed?: boolean }) => {
            if (error.code === 'ENOENT') {
                throw new Error('Zeta could not install or find yt-dlp. Check your connection to GitHub or install yt-dlp and add it to PATH.');
            }
            if (error.killed) throw new Error('The YouTube download via yt-dlp timed out.');
            const stderr = error.stderr?.toString() ?? '';
            if (/no such option: --js-runtimes/i.test(stderr)) {
                throw new Error('Zeta found an old yt-dlp. Update yt-dlp to the latest version and retry.');
            }
            if (browserProfile && (COOKIE_LOAD_ERROR.test(stderr) || /keychain|keyring/i.test(stderr))) {
                throw new YoutubeCookiesError('yt-dlp could not read the selected browser’s cookies. Close the browser and retry, or choose another profile or cookies file in Settings.');
            }
            if (cookiesFile && COOKIE_LOAD_ERROR.test(stderr)) {
                throw new YoutubeCookiesError('yt-dlp could not load the YouTube cookies file. Choose it again in Settings.');
            }
            if (/sign in|log in|cookies.*(?:expired|invalid)/i.test(stderr)) {
                if (browserProfile) throw new YoutubeCookiesError('YouTube requested sign-in. Sign in to YouTube in the selected browser profile and retry.');
                if (cookiesFile) throw new YoutubeCookiesError('YouTube rejected the session. Choose a fresh cookies.txt file in Settings.');
                throw new Error('YouTube requested sign-in. Choose a signed-in browser profile or a YouTube cookies file in Settings.');
            }
            if (/signature solving failed|n challenge solving failed|no supported JavaScript runtime|challenge solver script/i.test(stderr)) {
                throw new Error('yt-dlp could not solve YouTube\'s player challenge. Update yt-dlp to the latest version and make sure you can reach github.com, then retry.');
            }
            if (/HTTP (?:Error )?403|Requested format is not available|No (?:audio|video) formats found/i.test(stderr)) {
                throw new Error('YouTube did not provide playable audio to yt-dlp. Update yt-dlp to the latest version and retry.');
            }
            // CLI errors may include signed media URLs or local file paths.
            if (LEGACY_PLAYER_ERROR.test(stderr)) {
                throw new Error('This version of yt-dlp cannot handle the current YouTube player. Update yt-dlp to 2026.11.23 or newer and retry.');
            }
            const detail = ytDlpErrorDetail(stderr);
            console.warn('[yt-dlp] download failed:', detail);
            throw new Error(detail
                ? `yt-dlp could not download YouTube audio: ${detail}`
                : 'yt-dlp could not download YouTube audio. Check that yt-dlp and Node.js 22+ or Deno are up to date.');
        });
        if (!stdout.length) throw new Error('yt-dlp returned empty YouTube audio.');
        return stdout;
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
}
