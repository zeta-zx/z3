package com.zeta.z3;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;

/** Keeps linked remote playback controls available after switching apps. */
public final class ZetaWayshipService extends Service {
    private static final String CHANNEL = "zeta_wayship";
    private static final String STOP = "com.zeta.z3.STOP_BACKGROUND_WAYSHIP";
    private static final int NOTIFICATION_ID = 4138;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            ZetaPlayerPlugin.stopWayshipBackgroundByUser();
            stopSelf();
            return START_NOT_STICKY;
        }

        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Wayship remote control", NotificationManager.IMPORTANCE_LOW));
        }
        PendingIntent open = PendingIntent.getActivity(this, 0,
            new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stop = PendingIntent.getService(this, 0,
            new Intent(this, ZetaWayshipService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        var notification = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("Zeta remote control is active")
            .setContentText("Wayship can control playback while you use other apps.")
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(open)
            .addAction(0, "Stop background control", stop)
            .setOngoing(true)
            .setSilent(true)
            .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        ZetaPlayerPlugin.wayshipForegroundChanged(true);
        return START_NOT_STICKY;
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        if (rootIntent != null && new android.content.ComponentName(this, ZetaWidgetActionActivity.class).equals(rootIntent.getComponent())) return;
        stopSelf();
    }

    @Override public void onDestroy() {
        ZetaPlayerPlugin.wayshipForegroundChanged(false);
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
