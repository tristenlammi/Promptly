package org.promptly.pwtest.tabs;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/** One page, full screen, in the task of whoever opened it. As Chrome does: a link to an app is
 *  opened as a new task with nothing of the page's say over flags, component or animation; and a
 *  second launch at a page that is open goes to that one. */
public class PageActivity extends Activity {
    private static PageActivity open;
    private WebView web;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        String url = getIntent().getDataString();
        if (open != null && open.getTaskId() == getTaskId() && !open.isDestroyed()) {
            open.web.loadUrl(url);
            finish();
            overridePendingTransition(0, 0);
            return;
        }
        open = this;
        WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) return false;
                try {
                    Intent i = Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME);
                    i.addCategory(Intent.CATEGORY_BROWSABLE).setComponent(null).setSelector(null);
                    i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Exception e) {
                    Log.w("Tabs", "no app for it", e);
                }
                return true;
            }
        });
        // Below the clock and above the navigation bar, in the page's own colours, as Chrome does.
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF1C1917);
        web.setBackgroundColor(0xFF1C1917);
        root.addView(web);
        root.setOnApplyWindowInsetsListener((v, i) -> {
            v.setPadding(0, i.getSystemWindowInsetTop(), 0, i.getSystemWindowInsetBottom());
            return i.consumeSystemWindowInsets();
        });
        setContentView(root);
        web.loadUrl(url);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (open == this) open = null;
        super.onDestroy();
    }
}
