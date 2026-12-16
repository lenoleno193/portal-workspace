package com.lenon.apktest;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class MainActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 開いた回数と最初の日時は、更新後も残るかを見るために保存する
        SharedPreferences prefs = getSharedPreferences("apktest", MODE_PRIVATE);
        int opens = prefs.getInt("opens", 0);
        if (savedInstanceState == null) {
            opens++;
            prefs.edit().putInt("opens", opens).apply();
        }
        String first = prefs.getString("first", null);
        if (first == null) {
            first = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.JAPAN).format(new Date());
            prefs.edit().putString("first", first).apply();
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);

        TextView version = new TextView(this);
        version.setText("版 " + versionName());
        version.setTextSize(64);
        version.setGravity(Gravity.CENTER);
        root.addView(version);

        TextView info = new TextView(this);
        info.setText("開いた回数: " + opens + "\n最初に開いた日時:\n" + first);
        info.setTextSize(20);
        info.setGravity(Gravity.CENTER);
        root.addView(info);

        // ステータスバーなどに重ならないよう余白を足す
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(pad + insets.getSystemWindowInsetLeft(),
                    pad + insets.getSystemWindowInsetTop(),
                    pad + insets.getSystemWindowInsetRight(),
                    pad + insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(root);
    }

    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }
}
