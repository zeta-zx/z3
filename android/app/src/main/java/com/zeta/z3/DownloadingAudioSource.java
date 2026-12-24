package com.zeta.z3;

import android.net.Uri;
import android.os.SystemClock;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSpec;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.LinkedHashMap;

/** Media3 can read validated bytes while the ordinary offline download finishes. */
@UnstableApi
final class DownloadingAudioSource extends BaseDataSource {
    static final String SCHEME = "zeta-buffer";
    private static final LinkedHashMap<String, Transfer> transfers = new LinkedHashMap<>();

    static final class Transfer {
        final File partial, completed;
        final long size;
        private long available;
        private boolean failed;

        Transfer(File partial, File completed, long size) {
            this.partial = partial;
            this.completed = completed;
            this.size = size;
        }
        synchronized void advance(long bytes) {
            available = bytes;
            notifyAll();
        }
        synchronized void fail() {
            failed = true;
            notifyAll();
        }
        synchronized int readable(long offset, int wanted) throws IOException {
            long deadline = SystemClock.elapsedRealtime() + 25_000;
            while (!failed && available <= offset) {
                long left = deadline - SystemClock.elapsedRealtime();
                if (left <= 0) throw new IOException("Timed out waiting for audio.");
                try { wait(left); } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException("Audio read interrupted.", e);
                }
            }
            if (failed) throw new IOException("The audio download stopped.");
            return (int) Math.min(wanted, available - offset);
        }
    }

    static synchronized void register(String key, Transfer transfer) {
        transfers.put(key, transfer);
        if (transfers.size() > 16) transfers.remove(transfers.keySet().iterator().next());
    }

    static synchronized Transfer find(Uri uri) {
        if (!SCHEME.equals(uri.getScheme()) || !"audio".equals(uri.getHost()) || uri.getPathSegments().size() != 1) return null;
        return transfers.get(uri.getLastPathSegment());
    }

    private RandomAccessFile file;
    private Uri uri;
    private Transfer transfer;
    private long position, remaining;

    DownloadingAudioSource() { super(false); }

    @Override public long open(DataSpec spec) throws IOException {
        transferInitializing(spec);
        Transfer current = find(spec.uri);
        if (current == null || spec.position > current.size) throw new IOException("Audio is unavailable.");
        // The downloader atomically renames the file when it commits. An open
        // descriptor remains readable across that rename, including after a seek.
        try { file = new RandomAccessFile(current.partial, "r"); }
        catch (FileNotFoundException e) { file = new RandomAccessFile(current.completed, "r"); }
        position = spec.position;
        file.seek(position);
        remaining = current.size - position;
        if (spec.length != C.LENGTH_UNSET) remaining = Math.min(remaining, spec.length);
        uri = spec.uri;
        transfer = current;
        transferStarted(spec);
        return remaining;
    }

    @Override public int read(byte[] buffer, int offset, int length) throws IOException {
        if (length == 0) return 0;
        if (remaining == 0) return C.RESULT_END_OF_INPUT;
        int count = transfer.readable(position, (int) Math.min(remaining, length));
        file.readFully(buffer, offset, count);
        position += count;
        remaining -= count;
        bytesTransferred(count);
        return count;
    }

    @Override public Uri getUri() { return uri; }

    @Override public void close() throws IOException {
        try { if (file != null) file.close(); }
        finally {
            file = null;
            if (uri != null) transferEnded();
            uri = null;
            transfer = null;
        }
    }
}
