import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileAvatarUrl } from '../src/lib/wayship-profile.ts';

test('Wayship avatars can use an HTTPS CDN or a Wayship path', () => {
    assert.equal(profileAvatarUrl(' https://cdn.example.com/photo.webp '), 'https://cdn.example.com/photo.webp');
    assert.equal(profileAvatarUrl('/media/photo.png'), 'https://wayship.link/media/photo.png');
});

test('invalid or missing avatars fall back instead of loading a file', () => {
    for (const value of [null, 123, 'file:///tmp/foo', 'data:image/png,abc', 'http://example.com/photo', '//example.com/photo', '/\\example.com/photo', 'https://user:pass@example.com/photo']) {
        assert.equal(profileAvatarUrl(value), '');
    }
});
