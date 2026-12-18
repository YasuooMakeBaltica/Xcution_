package com.xcution.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/** Shows the XCUTION site full screen. */
public class MainActivity extends Activity {
    private static final int PICK_FILES = 1;
    private static final int ASK_CAMERA_MIC = 2;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private String host;
    private FrameLayout root;
    private WebView web;

    // Loading / problem screen shown over the site.
    private LinearLayout cover;
    private ProgressBar spinner;
    private TextView note;
    private Button action;
    private boolean failed;

    private ValueCallback<Uri[]> filesCallback;
    private PermissionRequest cameraMicRequest;
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;

    private final Runnable slowNote = () -> {
        if (cover.getVisibility() == View.VISIBLE && !failed) {
            note.setText(R.string.waking);
            note.setVisibility(View.VISIBLE);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        host = getString(R.string.siteHost);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.background));
        setContentView(root);
        fitSystemBars();
        buildCover();
        setUpBack();

        // If the app crashed last time, show why before anything else runs.
        String crash = takeLastCrash();
        if (crash != null) showCrash(crash);
        else startSite();
    }

    // ---------- The site ----------

    private void startSite() {
        try {
            web = new WebView(this);
        } catch (Throwable missingWebView) {
            showProblem(getString(R.string.noWebView), getString(R.string.openInBrowser),
                    v -> openOutside(Uri.parse(getString(R.string.launchUrl))));
            return;
        }
        web.setBackgroundColor(getColor(R.color.background));
        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        // Lets the site know it's inside the app (so it hides its "Install app" button).
        settings.setUserAgentString(settings.getUserAgentString() + " XcutionApp/" + BuildConfigInfo.version(this));

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String scheme = url.getScheme() == null ? "" : url.getScheme().toLowerCase(Locale.ROOT);
                if (isOurs(url) || scheme.equals("blob") || scheme.equals("data") || scheme.equals("about")) return false;
                openOutside(url); // Discord and other sites open in the browser
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                failed = false;
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                hideCover();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                hideCover();
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    failed = true;
                    showProblem(getString(R.string.offline), getString(R.string.tryAgain), v -> retry());
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filesCallback != null) filesCallback.onReceiveValue(null);
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                String[] types = mimeTypes(params.getAcceptTypes());
                if (types.length == 1) {
                    pick.setType(types[0]);
                } else {
                    pick.setType("*/*");
                    if (types.length > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types);
                }
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(pick, PICK_FILES);
                } catch (ActivityNotFoundException e) {
                    filesCallback = null;
                    return false;
                }
                filesCallback = callback;
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> askCameraMic(request));
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (cameraMicRequest == request) cameraMicRequest = null;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                fullscreenView = view;
                fullscreenCallback = callback;
                view.setBackgroundColor(Color.BLACK);
                ((FrameLayout) getWindow().getDecorView()).addView(view,
                        new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                hideSystemBars(true);
            }

            @Override
            public void onHideCustomView() {
                leaveFullscreen(false);
            }
        });

        web.loadUrl(urlFrom(getIntent()));
        handler.postDelayed(slowNote, 5000);
    }

    private boolean isOurs(Uri url) {
        return url != null && "https".equalsIgnoreCase(url.getScheme()) && host.equalsIgnoreCase(url.getHost());
    }

    private String urlFrom(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        return isOurs(data) ? data.toString() : getString(R.string.launchUrl);
    }

    private void openOutside(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (Exception ignored) {
            // Nothing on the phone can open it.
        }
    }

    private void retry() {
        failed = false;
        showLoading();
        if (web != null) web.reload();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (web != null && intent != null && isOurs(intent.getData())) web.loadUrl(intent.getData().toString());
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(slowNote);
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // ---------- Loading and problem screen ----------

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void buildCover() {
        cover = new LinearLayout(this);
        cover.setOrientation(LinearLayout.VERTICAL);
        cover.setGravity(Gravity.CENTER);
        cover.setBackgroundColor(getColor(R.color.background));
        cover.setPadding(dp(32), dp(32), dp(32), dp(32));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.splash);
        cover.addView(logo, new LinearLayout.LayoutParams(dp(132), dp(132)));

        spinner = new ProgressBar(this);
        LinearLayout.LayoutParams spinnerSize = new LinearLayout.LayoutParams(dp(28), dp(28));
        spinnerSize.topMargin = dp(18);
        cover.addView(spinner, spinnerSize);

        note = new TextView(this);
        note.setTextColor(getColor(R.color.text));
        note.setTextSize(15);
        note.setGravity(Gravity.CENTER);
        note.setLineSpacing(0, 1.25f);
        note.setVisibility(View.GONE);
        LinearLayout.LayoutParams noteSize = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        noteSize.topMargin = dp(18);
        cover.addView(note, noteSize);

        action = new Button(this);
        action.setVisibility(View.GONE);
        LinearLayout.LayoutParams actionSize = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        actionSize.topMargin = dp(18);
        cover.addView(action, actionSize);

        root.addView(cover, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void showLoading() {
        cover.setAlpha(1f);
        cover.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.VISIBLE);
        note.setVisibility(View.GONE);
        action.setVisibility(View.GONE);
        handler.removeCallbacks(slowNote);
        handler.postDelayed(slowNote, 5000);
    }

    private void showProblem(String message, String button, View.OnClickListener onClick) {
        handler.removeCallbacks(slowNote);
        cover.setAlpha(1f);
        cover.setVisibility(View.VISIBLE);
        spinner.setVisibility(View.GONE);
        note.setText(message);
        note.setVisibility(View.VISIBLE);
        action.setText(button);
        action.setOnClickListener(onClick);
        action.setVisibility(View.VISIBLE);
    }

    private void hideCover() {
        if (failed || cover.getVisibility() != View.VISIBLE) return;
        handler.removeCallbacks(slowNote);
        cover.animate().alpha(0f).setDuration(200).withEndAction(() -> {
            if (!failed) cover.setVisibility(View.GONE);
            cover.setAlpha(1f);
        });
    }

    // ---------- Phone integration ----------

    /** Android 15+ draws apps under the status and navigation bars, so keep the site clear of them and of the keyboard. */
    private void fitSystemBars() {
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        if (Build.VERSION.SDK_INT < 35) return;
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
            return WindowInsets.CONSUMED;
        });
    }

    private void setUpBack() {
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBack();
    }

    private void goBack() {
        if (fullscreenView != null) {
            leaveFullscreen(true);
        } else if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            moveTaskToBack(true); // keep the site loaded for next time
        }
    }

    private void leaveFullscreen(boolean tellSite) {
        if (fullscreenView == null) return;
        ((FrameLayout) getWindow().getDecorView()).removeView(fullscreenView);
        fullscreenView = null;
        hideSystemBars(false);
        if (tellSite && fullscreenCallback != null) fullscreenCallback.onCustomViewHidden();
        fullscreenCallback = null;
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars(boolean hide) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller == null) return;
            if (hide) {
                controller.hide(WindowInsets.Type.systemBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                controller.show(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(hide
                    ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    : 0);
        }
    }

    /** "image/*,video/mp4" or ".png" style accept lists, as Android file types. */
    private static String[] mimeTypes(String[] accept) {
        Set<String> out = new LinkedHashSet<>();
        if (accept != null) {
            for (String group : accept) {
                if (group == null) continue;
                for (String raw : group.split(",")) {
                    String type = raw.trim().toLowerCase(Locale.ROOT);
                    if (type.isEmpty()) continue;
                    if (type.startsWith(".")) type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
                    if (type != null && type.contains("/")) out.add(type);
                }
            }
        }
        return out.toArray(new String[0]);
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_FILES || filesCallback == null) return;
        Uri[] picked = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                picked = new Uri[clip.getItemCount()];
                for (int i = 0; i < picked.length; i++) picked[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                picked = new Uri[] { data.getData() };
            }
        }
        filesCallback.onReceiveValue(picked);
        filesCallback = null;
    }

    /** Camera and microphone, only for the site itself (for calls). */
    private void askCameraMic(PermissionRequest request) {
        if (!isOurs(request.getOrigin())) {
            request.deny();
            return;
        }
        List<String> missing = new ArrayList<>();
        for (String resource : request.getResources()) {
            String permission = permissionFor(resource);
            if (permission != null && checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) missing.add(permission);
        }
        if (missing.isEmpty()) {
            grantAllowed(request);
        } else {
            if (cameraMicRequest != null) cameraMicRequest.deny();
            cameraMicRequest = request;
            requestPermissions(missing.toArray(new String[0]), ASK_CAMERA_MIC);
        }
    }

    private static String permissionFor(String resource) {
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
        return null;
    }

    private void grantAllowed(PermissionRequest request) {
        List<String> allowed = new ArrayList<>();
        for (String resource : request.getResources()) {
            String permission = permissionFor(resource);
            if (permission != null && checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) allowed.add(resource);
        }
        if (allowed.isEmpty()) request.deny();
        else request.grant(allowed.toArray(new String[0]));
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != ASK_CAMERA_MIC || cameraMicRequest == null) return;
        grantAllowed(cameraMicRequest);
        cameraMicRequest = null;
    }

    // ---------- Crash report from last time ----------

    private String takeLastCrash() {
        File file = new File(getFilesDir(), App.CRASH_FILE);
        if (!file.exists()) return null;
        try (InputStream in = new FileInputStream(file)) {
            byte[] bytes = new byte[(int) Math.min(file.length(), 16000)];
            int read = in.read(bytes);
            return read > 0 ? new String(bytes, 0, read, StandardCharsets.UTF_8) : null;
        } catch (Exception e) {
            return null;
        } finally {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private void showCrash(String report) {
        new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle(R.string.crashTitle)
                .setMessage(getString(R.string.crashIntro) + "\n\n" + report)
                .setPositiveButton(R.string.copy, (dialog, which) -> {
                    ClipboardManager clipboard = getSystemService(ClipboardManager.class);
                    if (clipboard != null) clipboard.setPrimaryClip(ClipData.newPlainText("XCUTION error", report));
                    Toast.makeText(this, R.string.copied, Toast.LENGTH_SHORT).show();
                })
                .setNegativeButton(R.string.ok, null)
                .setOnDismissListener(dialog -> startSite())
                .show();
    }
}
