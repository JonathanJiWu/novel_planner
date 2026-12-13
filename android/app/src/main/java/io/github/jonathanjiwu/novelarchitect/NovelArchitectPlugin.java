package io.github.jonathanjiwu.novelarchitect;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Native features the web app needs on Android: saving an exported file where the writer chooses
 * (Downloads, Drive, ...), printing the plan through Android's print dialog (which offers Save as
 * PDF), opening account sign-in in the browser, matching the system bars to the app's theme, and
 * keeping the screen on while the writer plans. Called from web/app.js as
 * window.Capacitor.Plugins.NovelArchitect.
 */
@CapacitorPlugin(name = "NovelArchitect")
public class NovelArchitectPlugin extends Plugin {

    /** Opens the system "save as" screen; resolves { saved: false } if the writer cancels. */
    @PluginMethod
    public void saveText(PluginCall call) {
        if (call.getString("text") == null) {
            call.reject("There is nothing to save.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("mimeType", "text/plain"));
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("fileName", "novel-writing-plan.md"));
        try {
            startActivityForResult(call, intent, "onDocumentChosen");
        } catch (ActivityNotFoundException error) {
            call.reject("This device has no app for saving files.");
        }
    }

    @ActivityCallback
    private void onDocumentChosen(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            JSObject response = new JSObject();
            response.put("saved", false);
            call.resolve(response);
            return;
        }
        Uri uri = data.getData();
        byte[] bytes = call.getString("text", "").getBytes(StandardCharsets.UTF_8);
        new Thread(() -> {
            try {
                writeDocument(uri, bytes);
                JSObject response = new JSObject();
                response.put("saved", true);
                response.put("uri", uri.toString());
                call.resolve(response);
            } catch (IOException | SecurityException error) {
                call.reject("The file could not be written.", error);
            }
        }).start();
    }

    private void writeDocument(Uri uri, byte[] bytes) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        try {
            // "wt" truncates an existing file; some storage providers only accept "w".
            try (OutputStream output = resolver.openOutputStream(uri, "wt")) {
                writeAll(output, bytes, uri);
            }
        } catch (FileNotFoundException | IllegalArgumentException | UnsupportedOperationException error) {
            try (OutputStream output = resolver.openOutputStream(uri, "w")) {
                writeAll(output, bytes, uri);
            }
        }
    }

    private static void writeAll(OutputStream output, byte[] bytes, Uri uri) throws IOException {
        if (output == null) {
            throw new IOException("No output stream for " + uri);
        }
        output.write(bytes);
        output.flush();
    }

    /** Prints what the page currently shows (the print view); resolves when the print dialog closes. */
    @PluginMethod
    public void print(PluginCall call) {
        String jobName = call.getString("name", "Novel Architect writing plan");
        getActivity().runOnUiThread(() -> {
            PrintManager printManager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
            WebView webView = getBridge().getWebView();
            if (printManager == null || webView == null) {
                call.reject("Printing is not available on this device.");
                return;
            }
            PrintDocumentAdapter pageAdapter = webView.createPrintDocumentAdapter(jobName);
            PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
                @Override
                public void onStart() {
                    pageAdapter.onStart();
                }

                @Override
                public void onLayout(
                    PrintAttributes oldAttributes,
                    PrintAttributes newAttributes,
                    CancellationSignal cancellationSignal,
                    LayoutResultCallback callback,
                    Bundle extras
                ) {
                    pageAdapter.onLayout(oldAttributes, newAttributes, cancellationSignal, callback, extras);
                }

                @Override
                public void onWrite(
                    PageRange[] pages,
                    ParcelFileDescriptor destination,
                    CancellationSignal cancellationSignal,
                    WriteResultCallback callback
                ) {
                    pageAdapter.onWrite(pages, destination, cancellationSignal, callback);
                }

                @Override
                public void onFinish() {
                    pageAdapter.onFinish();
                    call.resolve();
                }
            };
            try {
                printManager.print(jobName, adapter, new PrintAttributes.Builder().build());
            } catch (RuntimeException error) {
                call.reject("Printing could not start.", error);
            }
        });
    }

    /**
     * Opens a web page in the system browser. Signing in with Google or GitHub happens there
     * (providers refuse embedded pages); Supabase then returns to the app through the
     * io.github.jonathanjiwu.novelarchitect://login-callback link (see AndroidManifest.xml).
     */
    @PluginMethod
    public void openExternal(PluginCall call) {
        Uri uri = Uri.parse(call.getString("url", ""));
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            call.reject("Only web addresses can be opened.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException error) {
            call.reject("No browser is installed to sign in with.");
        }
    }

    /** Colors the window behind the page and picks light or dark status and navigation bar icons. */
    @PluginMethod
    @SuppressWarnings("deprecation")
    public void setAppearance(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", true));
        int color;
        try {
            color = Color.parseColor(call.getString("color", "#080909"));
        } catch (IllegalArgumentException error) {
            call.reject("Unknown color.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            window.getDecorView().setBackgroundColor(color);
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.setBackgroundColor(color);
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                // Before Android 15 the bars have their own background; from 15 on the page draws behind them.
                window.setStatusBarColor(color);
                window.setNavigationBarColor(color);
            }
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
            call.resolve();
        });
    }

    /**
     * Keeps the screen from dimming and locking while the app is in front (writers often think,
     * read, or dictate without touching the screen). FLAG_KEEP_SCREEN_ON needs no permission and
     * only applies while this window is visible: the screen turns off as usual once the writer
     * leaves the app or presses the power button.
     */
    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            if (enabled) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            JSObject result = new JSObject();
            result.put("enabled", enabled);
            call.resolve(result);
        });
    }
}
