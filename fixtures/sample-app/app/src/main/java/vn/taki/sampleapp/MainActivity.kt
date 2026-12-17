package vn.taki.sampleapp

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.concurrent.thread

/**
 * Ứng dụng Android mẫu cho bài nghiệm thu Mục 01 & Mục 10:
 * - Bộ đếm lưu bền vững (SharedPreferences) để kiểm tra không mất số khi mở lại ứng dụng.
 * - Ô nhập văn bản (hỗ trợ tiếng Việt, ví dụ "Chào Kiếm").
 * - Nút gửi yêu cầu HTTP/HTTPS kèm mã đối chiếu correlationId tới máy chủ thử nghiệm.
 * - Nhãn nhận dạng phiên độc lập của từng máy.
 */
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("taki_sample_state", Context.MODE_PRIVATE)
        val sessionId = prefs.getString("session_id", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("session_id", it).apply()
        }

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 32, 32, 32)
        }

        val sessionLabel = TextView(this).apply {
            contentDescription = "session_label"
            text = "Phiên: $sessionId"
        }

        val counterView = TextView(this).apply {
            contentDescription = "counter"
            textSize = 28f
            text = prefs.getInt("counter", 0).toString()
        }

        val inputNote = EditText(this).apply {
            contentDescription = "input_note"
            hint = "Nhập văn bản kiểm thử..."
            setText(prefs.getString("note", ""))
        }

        val incrementBtn = Button(this).apply {
            contentDescription = "increment"
            text = "Tăng bộ đếm (+1)"
            setOnClickListener {
                val next = prefs.getInt("counter", 0) + 1
                prefs.edit().putInt("counter", next).putString("note", inputNote.text.toString()).apply()
                counterView.text = next.toString()
            }
        }

        val resetBtn = Button(this).apply {
            contentDescription = "reset"
            text = "Đặt lại về 0"
            setOnClickListener {
                prefs.edit().putInt("counter", 0).apply()
                counterView.text = "0"
            }
        }

        val probeStatus = TextView(this).apply {
            contentDescription = "probe_result"
            text = "Chưa gửi kiểm tra mạng"
        }

        val probeBtn = Button(this).apply {
            contentDescription = "send_probe"
            text = "Gửi yêu cầu kiểm tra mạng"
            setOnClickListener {
                val corrId = "app_${System.currentTimeMillis()}"
                thread {
                    try {
                        // 10.0.2.2 trỏ về loopback của máy chủ Mac/Linux từ Android Emulator
                        val url = URL("http://10.0.2.2:18090/probe?correlationId=$corrId")
                        val conn = url.openConnection() as HttpURLConnection
                        conn.connectTimeout = 5000
                        conn.readTimeout = 5000
                        val code = conn.responseCode
                        val body = conn.inputStream.bufferedReader().readText()
                        runOnUiThread { probeStatus.text = "HTTP $code: $body" }
                    } catch (e: Exception) {
                        runOnUiThread { probeStatus.text = "Lỗi mạng: ${e.message}" }
                    }
                }
            }
        }

        layout.addView(sessionLabel)
        layout.addView(counterView)
        layout.addView(inputNote)
        layout.addView(incrementBtn)
        layout.addView(resetBtn)
        layout.addView(probeBtn)
        layout.addView(probeStatus)
        setContentView(layout)
    }
}
