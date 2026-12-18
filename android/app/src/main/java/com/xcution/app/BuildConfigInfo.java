package com.xcution.app;

import android.content.Context;
import android.content.pm.PackageInfo;

/** The app's version name, for crash reports and the site's user agent. */
final class BuildConfigInfo {
    private BuildConfigInfo() {}

    static String version(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return info.versionName;
        } catch (Exception e) {
            return "?";
        }
    }
}
