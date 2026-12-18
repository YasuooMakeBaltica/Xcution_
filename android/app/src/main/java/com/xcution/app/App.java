package com.xcution.app;

import android.app.Application;
import android.os.Build;

import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;

/** Saves the error if the app ever crashes, so the next launch can show it. */
public class App extends Application {
    static final String CRASH_FILE = "last-crash.txt";

    @Override
    public void onCreate() {
        super.onCreate();
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            try {
                StringWriter trace = new StringWriter();
                error.printStackTrace(new PrintWriter(trace));
                String report = "App " + BuildConfigInfo.version(this)
                        + " · Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")"
                        + " · " + Build.MANUFACTURER + " " + Build.MODEL + "\n\n" + trace;
                try (FileOutputStream out = new FileOutputStream(new File(getFilesDir(), CRASH_FILE))) {
                    out.write(report.getBytes(StandardCharsets.UTF_8));
                }
            } catch (Throwable ignored) {
                // Never let the crash report itself get in the way.
            }
            if (previous != null) previous.uncaughtException(thread, error);
        });
    }
}
