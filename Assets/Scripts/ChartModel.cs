using System;
using System.Collections.Generic;
using UnityEngine;

namespace Nolane
{
    public enum NoteKind
    {
        Tap,
        Hold,
        // 押せば必ず PERFECT+、押せなければ MISS
        PNote,
    }

    // 譜面の難易度。1曲（同じ music を指す譜面）に Easy / Normal / Hard を1つずつ持てる
    public enum Difficulty
    {
        Easy,
        Normal,
        Hard,
    }

    public static class ChartLevel
    {
        // レベルは 1〜10.9 を 0.1 刻みで持つ。値は 10 倍した整数（1.0 → 10、10.9 → 109）。0 は未設定
        public const int None = 0;
        public const int Min = 10;
        public const int Max = 109;
        public const int DifficultyCount = 3;

        public static string Format(int level) =>
            level == None ? "-" : $"{level / 10}.{level % 10}";

        public static string Name(Difficulty difficulty)
        {
            switch (difficulty)
            {
                case Difficulty.Easy: return "EASY";
                case Difficulty.Hard: return "HARD";
                default: return "NORMAL";
            }
        }
    }

    public sealed class LaneDef
    {
        // 専用キーのキー番号（0〜5。1〜4 が D F J K、0 と 5 が S L）、AnyKey は任意キーレーン
        public const int AnyKey = -1;

        // レーン名（d-<組>-<キー> か a-<番号>）
        public string Name;
        public int Key;
        public float Width = StageLayout.DefaultLaneWidth;
    }

    // レーンのある時刻での見た目。Position は判定位置（レーン根元）。
    public struct LaneState
    {
        public Vector2 Position;
        public float Rotation;
        public float Scale;
        // 進行方向の倍率。負にするとレーンが上下反転する
        public float ScaleY;
        public float Alpha;
    }

    // 譜面の速度変化。Time 以降のノーツの流れる速さに Multiplier を掛ける（0 で停止、負で逆走）
    public struct SpeedChange
    {
        public double Time;
        public double Multiplier;
    }

    // 速度倍率を時刻で積分した位置（秒）。ノーツの表示位置はこの差で決まる
    public sealed class ScrollTrack
    {
        private readonly double[] _times;
        private readonly double[] _positions;
        private readonly double[] _mults;

        // changes は時刻順。同じ時刻なら後のものが勝つ
        public ScrollTrack(List<SpeedChange> changes)
        {
            int n = changes.Count;
            _times = new double[n];
            _positions = new double[n];
            _mults = new double[n];
            for (int i = 0; i < n; i++)
            {
                _times[i] = changes[i].Time;
                _mults[i] = changes[i].Multiplier;
                _positions[i] = i == 0 ? _times[0] : _positions[i - 1] + (_times[i] - _times[i - 1]) * _mults[i - 1];
            }
        }

        public double Position(double t)
        {
            // t より前に始まった最後の区間
            int lo = 0, hi = _times.Length - 1, found = -1;
            while (lo <= hi)
            {
                int mid = (lo + hi) / 2;
                if (_times[mid] < t)
                {
                    found = mid;
                    lo = mid + 1;
                }
                else hi = mid - 1;
            }
            return found < 0 ? t : _positions[found] + (t - _times[found]) * _mults[found];
        }

        // 譜面全体の速度変化とレーンだけの速度変化を掛け合わせた変化の並び
        public static List<SpeedChange> Combine(List<SpeedChange> global, List<SpeedChange> lane)
        {
            var times = new SortedSet<double>();
            foreach (var c in global) times.Add(c.Time);
            foreach (var c in lane) times.Add(c.Time);
            var result = new List<SpeedChange>();
            foreach (double t in times)
                result.Add(new SpeedChange { Time = t, Multiplier = MultiplierAt(global, t) * MultiplierAt(lane, t) });
            return result;
        }

        private static double MultiplierAt(List<SpeedChange> changes, double t)
        {
            double mult = 1;
            foreach (var c in changes)
            {
                if (c.Time > t) break;
                mult = c.Multiplier;
            }
            return mult;
        }
    }

    public sealed class Note
    {
        public NoteKind Kind;
        public int Lane;
        public double Time;
        // Hold の終点時刻
        public double EndTime;
        // Hold の途中判定点の間隔
        public double TickInterval;
        public long Combo = 1;
    }

    public sealed class Chart
    {
        public string Title;
        // 書いていなければ null
        public string Artist;
        // Music フォルダ（Resources/Music か Songs/Music）の音声ファイル名（拡張子なし）
        public string Music;
        public Difficulty Difficulty = Difficulty.Normal;
        // ChartLevel の形（10 倍した整数、0 は未設定）
        public int Level = ChartLevel.None;
        public double Bpm;
        public double Offset;
        public double Length;
        public readonly List<LaneDef> Lanes = new List<LaneDef>();
        public readonly List<Note> Notes = new List<Note>();
        // 譜面全体の速度変化（レーンだけの速度変化は LaneScroll に掛け合わせてある）
        public readonly List<SpeedChange> SpeedChanges = new List<SpeedChange>();
        public ScrollTrack[] LaneScroll;
        public StageLayout Layout;

        public LaneState LaneMotion(int lane, double t) => Layout.Evaluate(lane, t);

        // レーン lane の、時刻 t までの速度倍率の積分（秒）
        public double Scroll(int lane, double t) => LaneScroll[lane].Position(t);
    }
}
