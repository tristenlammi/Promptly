package org.promptly.pwtest.tabs;

import android.net.Uri;
import android.os.Bundle;

import androidx.browser.customtabs.CustomTabsService;
import androidx.browser.customtabs.CustomTabsSessionToken;

import java.util.List;

/** Says yes to everything a trusted web activity's launcher asks. */
public class TabsService extends CustomTabsService {
    @Override protected boolean warmup(long flags) { return true; }
    @Override protected boolean newSession(CustomTabsSessionToken token) { return true; }
    @Override protected boolean mayLaunchUrl(CustomTabsSessionToken t, Uri u, Bundle e, List<Bundle> o) { return true; }
    @Override protected Bundle extraCommand(String name, Bundle args) { return null; }
    @Override protected boolean updateVisuals(CustomTabsSessionToken t, Bundle b) { return true; }
    @Override protected boolean requestPostMessageChannel(CustomTabsSessionToken t, Uri u) { return false; }
    @Override protected int postMessage(CustomTabsSessionToken t, String m, Bundle e) { return RESULT_FAILURE_DISALLOWED; }
    @Override protected boolean validateRelationship(CustomTabsSessionToken t, int r, Uri u, Bundle e) { return true; }
    @Override protected boolean receiveFile(CustomTabsSessionToken t, Uri u, int p, Bundle e) { return false; }
}
