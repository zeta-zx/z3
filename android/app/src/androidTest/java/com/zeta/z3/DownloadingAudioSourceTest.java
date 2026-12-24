package com.zeta.z3;

import android.net.Uri;
import androidx.media3.common.C;
import androidx.media3.datasource.DataSpec;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.Test;
import static org.junit.Assert.*;

public class DownloadingAudioSourceTest {
    @Test public void seekWaitsForBytesAndSurvivesCommit() throws Exception {
        File dir = InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir();
        File part = File.createTempFile("audio-test", ".part", dir);
        File completed = new File(dir, part.getName() + ".m4a");
        String key = UUID.randomUUID().toString();
        Uri uri = Uri.parse("zeta-buffer://audio/" + key);
        var transfer = new DownloadingAudioSource.Transfer(part, completed, 4);
        DownloadingAudioSource.register(key, transfer);
        var source = new DownloadingAudioSource();
        var reader = Executors.newSingleThreadExecutor();
        try (var writer = new FileOutputStream(part)) {
            writer.write(new byte[]{1, 2});
            transfer.advance(2);
            assertEquals(2, source.open(new DataSpec.Builder().setUri(uri).setPosition(2).build()));
            byte[] bytes = new byte[2];
            var read = reader.submit(() -> source.read(bytes, 0, bytes.length));
            assertThrows(TimeoutException.class, () -> read.get(100, TimeUnit.MILLISECONDS));
            writer.write(new byte[]{3, 4});
            transfer.advance(4);
            assertEquals(2, read.get(2, TimeUnit.SECONDS).intValue());
            assertArrayEquals(new byte[]{3, 4}, bytes);
            assertEquals(C.RESULT_END_OF_INPUT, source.read(bytes, 0, 1));
            source.close();
            assertTrue(part.renameTo(completed));
            assertEquals(4, source.open(new DataSpec(uri)));
            assertEquals(2, source.read(bytes, 0, 2));
            assertArrayEquals(new byte[]{1, 2}, bytes);
            transfer.fail();
            assertThrows(IOException.class, () -> source.read(bytes, 0, 1));
        } finally {
            source.close();
            reader.shutdownNow();
            part.delete();
            completed.delete();
        }
    }
}
