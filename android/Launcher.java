package me.arnite.studio;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

/** The browser owns storage, networking, login, permission prompts and origin verification. */
public final class Launcher extends Activity {
    private static final Uri HOME = Uri.parse("https://www.arnite.me/");
    private final Handler timer = new Handler(Looper.getMainLooper());
    private boolean bound, launched;
    private final CustomTabsServiceConnection connection = new CustomTabsServiceConnection() {
        @Override public void onCustomTabsServiceConnected(ComponentName name, CustomTabsClient client) {
            if (launched || isDestroyed() || isFinishing()) return;
            try {
                client.warmup(0);
                CustomTabsSession session = client.newSession(null);
                if (session != null) {
                    new TrustedWebActivityIntentBuilder(HOME).build(session).launchTrustedWebActivity(Launcher.this);
                    launched = true;
                    finish();
                    return;
                }
            } catch (RuntimeException unavailable) { /* browser may have closed */ }
            fallback();
        }
        @Override public void onServiceDisconnected(ComponentName name) { fallback(); }
    };

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        // Never forward caller-supplied extras, deep links or intent flags.
        try {
            String browser = CustomTabsClient.getPackageName(this, null);
            if (browser != null) bound = CustomTabsClient.bindCustomTabsService(this, browser, connection);
        } catch (RuntimeException unavailable) { bound = false; }
        if (bound) timer.postDelayed(new Runnable() { public void run() { fallback(); } }, 2500);
        else fallback();
    }
    private void fallback() {
        if (launched || isDestroyed() || isFinishing()) return;
        launched = true;
        try { startActivity(new Intent(Intent.ACTION_VIEW, HOME).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (RuntimeException missing) { Toast.makeText(this, "Install a browser to open www.arnite.me", Toast.LENGTH_LONG).show(); }
        finish();
    }
    @Override protected void onDestroy() {
        timer.removeCallbacksAndMessages(null);
        if (bound) unbindService(connection);
        super.onDestroy();
    }
}
