package com.zeta.z3;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

public final class ZetaBackgroundWebView extends CapacitorWebView {
    private int windowVisibility = View.VISIBLE;
    private boolean playback;
    private boolean wayship;

    public ZetaBackgroundWebView(Context context, AttributeSet attributes) {
        super(context, attributes);
    }

    // Media3 plays the audio, but the local web app chooses the next song and
    // handles Wayship commands. Don't let Chromium throttle that controller
    // as a hidden page while either foreground service is doing this work.
    @Override protected void onWindowVisibilityChanged(int visibility) {
        windowVisibility = visibility;
        updateVisibility();
    }

    void setPlaybackActive(boolean active) {
        if (playback == active) return;
        playback = active;
        if (isAttachedToWindow()) updateVisibility();
    }

    void setWayshipActive(boolean active) {
        if (wayship == active) return;
        wayship = active;
        if (isAttachedToWindow()) updateVisibility();
    }

    private void updateVisibility() {
        // This changes WebView scheduling only. Android still hides the window.
        super.onWindowVisibilityChanged(playback || wayship ? View.VISIBLE : windowVisibility);
    }
}
