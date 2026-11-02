using System.Collections.Generic;
using UnityEngine;
using UnityEngine.InputSystem;

namespace Nolane
{
    // 判定調整画面。一定間隔のクリック音とノーツに合わせて叩き、ずれの平均を判定オフセットにする
    public sealed partial class NolaneGame
    {
        private const double CalibrationInterval = 0.5;
        private const int CalibrationSamples = 24;
        private const int CalibrationNoteCount = 10;

        private readonly List<double> _calDeltas = new List<double>();
        private readonly List<SpriteRenderer> _calNotes = new List<SpriteRenderer>();
        private AudioSource[] _metronome;
        private AudioClip _metroClick;
        private AudioClip _metroAccent;
        private SpriteRenderer _calJudgeLine;
        private double _calStartDsp;
        private double _calTime;
        private int _calNextBeat;
        private double _calLastDelta = double.NaN;
        private double _calLastTapAt = -10;

        private void StartCalibration()
        {
            _audio.Stop();
            StopPreview();
            if (_world != null)
                Destroy(_world.gameObject);
            _lanes.Clear();
            _notes.Clear();
            _calNotes.Clear();
            _calDeltas.Clear();
            _calLastDelta = double.NaN;

            if (_metronome == null)
            {
                _metronome = new AudioSource[4];
                for (int i = 0; i < _metronome.Length; i++)
                {
                    _metronome[i] = gameObject.AddComponent<AudioSource>();
                    _metronome[i].playOnAwake = false;
                }
                _metroClick = CreateTick("MetroClick", 1400f, 0.15f);
                _metroAccent = CreateTick("MetroAccent", 2100f, 0.15f);
            }

            _world = new GameObject("Calibration").transform;
            var lane = new GameObject("Lane").transform;
            lane.SetParent(_world, false);
            lane.localPosition = new Vector3(0, -3.6f, 0);
            var background = Quad(lane, "Background", new Color(0.3f, 0.3f, 0.35f, 0.45f), 0);
            Place(background, 0, laneLength, StageLayout.DefaultLaneWidth);
            _calJudgeLine = Quad(lane, "JudgeLine", Color.white, 1);
            Place(_calJudgeLine, -0.04f, 0.04f, StageLayout.DefaultLaneWidth);
            for (int i = 0; i < CalibrationNoteCount; i++)
            {
                var note = Quad(lane, "Note", AnyColor, 3);
                note.transform.localScale = new Vector3(StageLayout.DefaultLaneWidth * 0.92f, 0.26f, 1);
                note.enabled = false;
                _calNotes.Add(note);
            }

            _calStartDsp = AudioSettings.dspTime + 1.0;
            _calTime = -1.0;
            _calNextBeat = 0;
            _phase = Phase.Calibrate;
        }

        private double RecommendedOffsetMs()
        {
            if (_calDeltas.Count == 0) return 0;
            double sum = 0;
            foreach (var d in _calDeltas) sum += d;
            return sum / _calDeltas.Count * 1000;
        }

        private void UpdateCalibration(Keyboard kb)
        {
            if (kb != null)
            {
                if (kb.escapeKey.wasPressedThisFrame)
                {
                    StopMetronome();
                    ShowTitle();
                    return;
                }
                if (kb.enterKey.wasPressedThisFrame || kb.numpadEnterKey.wasPressedThisFrame)
                {
                    if (_calDeltas.Count >= 4)
                    {
                        _offsetMs = Mathf.Clamp(Mathf.RoundToInt((float)RecommendedOffsetMs()), -MaxOffsetMs, MaxOffsetMs);
                        PlayerPrefs.SetInt(OffsetPref, _offsetMs);
                        PlayerPrefs.Save();
                        _settingShownAt = Time.unscaledTimeAsDouble;
                    }
                    StopMetronome();
                    ShowTitle();
                    return;
                }
                if (kb.backspaceKey.wasPressedThisFrame)
                {
                    _calDeltas.Clear();
                    _calLastDelta = double.NaN;
                    return;
                }
            }

            double target = AudioSettings.dspTime - _calStartDsp;
            _calTime += Time.unscaledDeltaTime;
            double drift = target - _calTime;
            if (System.Math.Abs(drift) > 0.05) _calTime = target;
            else _calTime += drift * 0.1;

            // クリック音は少し先まで dsp 時刻で予約しておく
            while (_calStartDsp + _calNextBeat * CalibrationInterval < AudioSettings.dspTime + 0.3)
            {
                var source = _metronome[_calNextBeat % _metronome.Length];
                source.clip = _calNextBeat % 4 == 0 ? _metroAccent : _metroClick;
                source.volume = 0.9f;
                source.PlayScheduled(_calStartDsp + _calNextBeat * CalibrationInterval);
                _calNextBeat++;
            }

            PollPresses(kb, _calTime, out var keyHits, out bool otherHit);
            PlayInputSound(keyHits.Count > 0 || otherHit);
            if (keyHits.Count > 0 || otherHit)
            {
                double nearest = System.Math.Round(_calTime / CalibrationInterval);
                double delta = _calTime - nearest * CalibrationInterval;
                if (nearest >= 0 && System.Math.Abs(delta) < CalibrationInterval * 0.4)
                {
                    _calDeltas.Add(delta);
                    if (_calDeltas.Count > CalibrationSamples) _calDeltas.RemoveAt(0);
                    _calLastDelta = delta;
                    _calLastTapAt = _calTime;
                }
            }

            int firstBeat = (int)System.Math.Ceiling((_calTime - 0.2) / CalibrationInterval);
            for (int i = 0; i < _calNotes.Count; i++)
            {
                int beat = System.Math.Max(0, firstBeat) + i;
                float y = (float)(beat * CalibrationInterval - _calTime) * _hiSpeed * SpeedUnit;
                var note = _calNotes[i];
                note.enabled = y >= -0.5f && y <= laneLength;
                note.transform.localPosition = new Vector3(0, y, 0);
            }
            float flash = Mathf.Clamp01(1 - (float)(_calTime - _calLastTapAt) / 0.15f);
            _calJudgeLine.transform.localScale = new Vector3(StageLayout.DefaultLaneWidth, 0.08f + flash * 0.12f, 1);
        }

        private void StopMetronome()
        {
            if (_metronome == null) return;
            foreach (var source in _metronome) source.Stop();
        }

        private void DrawCalibration()
        {
            GUI.color = Color.white;
            GUI.Label(new Rect(0, 40, 1920, 70), "判定調整", _mid);
            GUI.Label(new Rect(0, 110, 1920, 50),
                "ノーツが判定線に重なる瞬間（クリック音）に合わせて、好きなキーかマウスを叩いてください", _small.Center());

            double mean = RecommendedOffsetMs();
            double variance = 0;
            foreach (var d in _calDeltas) variance += (d * 1000 - mean) * (d * 1000 - mean);
            double stdDev = _calDeltas.Count > 1 ? System.Math.Sqrt(variance / (_calDeltas.Count - 1)) : 0;

            var left = new GUIStyle(_small) { fontSize = 30 };
            string last = double.IsNaN(_calLastDelta)
                ? "—"
                : $"{_calLastDelta * 1000:+0;-0;0} ms（いまのオフセットで判定すると {_calLastDelta * 1000 - _offsetMs:+0;-0;0} ms）";
            GUI.Label(new Rect(60, 220, 1100, 300),
                $"打鍵数  {_calDeltas.Count} / {CalibrationSamples}\n" +
                $"平均のずれ  {mean:+0;-0;0} ms（ばらつき ±{stdDev:0} ms）\n" +
                $"直近の打鍵  {last}\n\n" +
                $"推奨オフセット  {Mathf.RoundToInt((float)mean):+0;-0;0} ms\n" +
                $"現在のオフセット  {_offsetMs:+0;-0;0} ms", left);

            // ずれの分布: 中央が0ms、左右が ±150ms。正の値ほど遅く叩いている
            const float barX = 1220, barY = 300, barW = 620, range = 150;
            GUI.color = new Color(1, 1, 1, 0.3f);
            GUI.DrawTexture(new Rect(barX, barY, barW, 4), Texture2D.whiteTexture);
            GUI.DrawTexture(new Rect(barX + barW / 2 - 1, barY - 30, 2, 64), Texture2D.whiteTexture);
            for (int i = 0; i < _calDeltas.Count; i++)
            {
                float ms = Mathf.Clamp((float)(_calDeltas[i] * 1000), -range, range);
                float x = barX + barW / 2 + ms / range * (barW / 2);
                float age = (float)(_calDeltas.Count - 1 - i) / CalibrationSamples;
                GUI.color = new Color(1f, 0.8f, 0.3f, 1 - age * 0.8f);
                GUI.DrawTexture(new Rect(x - 2, barY - 20, 4, 44), Texture2D.whiteTexture);
            }
            if (_calDeltas.Count > 0)
            {
                float x = barX + barW / 2 + Mathf.Clamp((float)mean, -range, range) / range * (barW / 2);
                GUI.color = new Color(0.4f, 0.9f, 1f);
                GUI.DrawTexture(new Rect(x - 3, barY - 34, 6, 72), Texture2D.whiteTexture);
            }
            GUI.color = Color.white;
            GUI.Label(new Rect(barX - 100, barY + 40, 260, 40), "-150 ms（早い）", _small);
            GUI.Label(new Rect(barX + barW - 160, barY + 40, 260, 40), "+150 ms（遅い）", _small);

            GUI.Label(new Rect(0, 960, 1920, 60),
                "Enter: 推奨値を適用して戻る   Backspace: 測り直す   ←→: 手動で微調整   Esc: 適用せずに戻る", _small.Center());
            DrawSettings();
        }
    }
}
