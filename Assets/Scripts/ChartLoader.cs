using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

namespace Nolane
{
    // 曲選択に出す譜面の情報（譜面全体を読まずに冒頭の指定だけ拾う）
    public struct ChartInfo
    {
        public string Title;
        // 書いていなければ null
        public string Artist;
        public string Music;
        public double Bpm;
        // 曲選択でループするプレビュー区間（秒）
        public double PreviewStart;
        public double PreviewLength;
        // 書いていなければ Normal。読めない値も Normal として並べ、プレイしようとしたときに知らせる
        public Difficulty Difficulty;
        // ChartLevel の形（10 倍した整数、0 は未設定）
        public int Level;
    }

    // 手打ち譜面テキストの読み込み。書式は Docs/ChartFormat.md
    public static class ChartLoader
    {
        private static readonly Regex ItemPattern =
            new Regex(@"^(d-\d+(?:-\d+)?|a-\d+)(?:h(\d+)|(p))?(?:x(\d+))?$", RegexOptions.Compiled);
        private static readonly Regex LaneNamePattern = new Regex(@"^(?:d-(\d+)(?:-(\d+))?|a-(\d+))$", RegexOptions.Compiled);
        private static readonly Regex GroupName = new Regex(@"^[A-Za-z_][A-Za-z0-9_]+$", RegexOptions.Compiled);
        private static readonly Regex LevelPattern = new Regex(@"^([0-9]{1,2})(?:\.([0-9]))?$", RegexOptions.Compiled);

        // 8分間隔の HOLD 途中判定点
        private const double HoldTickBeats = 0.5;
        // preview がない譜面のプレビュー区間の長さ（16分の数。16小節）
        private const double DefaultPreviewLength = 256;
        // 専用キーの番号。1〜4 が標準（D F J K）、0 と 5 は特殊な用途の追加キー（S L）
        public const int MinKey = 0;
        public const int MaxKey = 5;
        public const int StandardKeyFirst = 1;
        public const int StandardKeyLast = 4;
        // 専用キーの組と任意キーレーンの上限
        public const int MaxSets = 32;
        public const int MaxAnyLanes = 256;

        private static readonly string[] PropNames = { "x", "y", "rot", "scale", "sy", "alpha" };
        private static readonly float[] DefaultLaneX = { -2.25f, -0.75f, 0.75f, 2.25f };
        private const float DefaultJudgeY = -3.6f;

        private sealed class Line
        {
            public int No;
            public string[] Words;
        }

        public static ChartInfo ReadInfo(string text, string name)
        {
            var info = new ChartInfo { Title = name, Music = name, Bpm = 150, Difficulty = Difficulty.Normal, Level = ChartLevel.None };
            double offset = 0, previewAt = 0, previewLength = DefaultPreviewLength;
            foreach (var raw in text.Split('\n'))
            {
                string line = StripComment(raw);
                if (line.StartsWith("title ", StringComparison.Ordinal)) info.Title = line.Substring(6).Trim();
                else if (line.StartsWith("artist ", StringComparison.Ordinal)) info.Artist = line.Substring(7).Trim();
                else if (line.StartsWith("music ", StringComparison.Ordinal)) info.Music = line.Substring(6).Trim();
                else if (line.StartsWith("bpm ", StringComparison.Ordinal))
                    double.TryParse(line.Substring(4).Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out info.Bpm);
                else
                {
                    // 難易度とレベルは Load と同じく空白（タブも）で区切って読む
                    var words = line.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
                    if (words.Length == 4 && words[0] == "preview" && TryParsePreview(words, out double at, out double length))
                    {
                        previewAt = at;
                        previewLength = length;
                    }
                    if (words.Length != 2) continue;
                    if (words[0] == "difficulty" && TryParseDifficulty(words[1], out var difficulty)) info.Difficulty = difficulty;
                    else if (words[0] == "level" && TryParseLevel(words[1], out int level)) info.Level = level;
                    else if (words[0] == "offset" && double.TryParse(words[1], NumberStyles.Float, CultureInfo.InvariantCulture, out double value)) offset = value;
                }
            }
            double sixteenth = 15.0 / (info.Bpm > 0 ? info.Bpm : 150);
            info.PreviewStart = offset + previewAt * sixteenth;
            info.PreviewLength = previewLength * sixteenth;
            return info;
        }

        // preview <小節> <16分の位置> <長さ>。位置と長さは 16分の数で返す
        private static bool TryParsePreview(string[] words, out double at, out double length)
        {
            at = length = 0;
            if (!double.TryParse(words[1], NumberStyles.Float, CultureInfo.InvariantCulture, out double bar) || bar < 0) return false;
            if (!double.TryParse(words[2], NumberStyles.Float, CultureInfo.InvariantCulture, out double pos) || pos < 0) return false;
            if (!double.TryParse(words[3], NumberStyles.Float, CultureInfo.InvariantCulture, out length) || length <= 0) return false;
            at = bar * 16 + pos;
            return true;
        }

        // easy / normal / hard（大文字小文字は問わない）
        public static bool TryParseDifficulty(string text, out Difficulty difficulty)
        {
            switch (text.ToLowerInvariant())
            {
                case "easy": difficulty = Difficulty.Easy; return true;
                case "normal": difficulty = Difficulty.Normal; return true;
                case "hard": difficulty = Difficulty.Hard; return true;
                default: difficulty = Difficulty.Normal; return false;
            }
        }

        // 1〜10.9 を 0.1 刻みで（7、7.0、10.9）。10 倍した整数で返す
        public static bool TryParseLevel(string text, out int level)
        {
            level = ChartLevel.None;
            var m = LevelPattern.Match(text);
            if (!m.Success) return false;
            int value = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) * 10
                + (m.Groups[2].Success ? m.Groups[2].Value[0] - '0' : 0);
            if (value < ChartLevel.Min || value > ChartLevel.Max) return false;
            level = value;
            return true;
        }

        private static string StripComment(string line)
        {
            int hash = line.IndexOf('#');
            return (hash >= 0 ? line.Substring(0, hash) : line).Trim();
        }

        public static Chart Load(string text, double length, string name = "")
        {
            var info = ReadInfo(text, name);
            var chart = new Chart
            {
                Title = info.Title, Artist = info.Artist, Music = info.Music, Difficulty = info.Difficulty, Level = info.Level,
                Bpm = 150, Offset = 0, Length = length,
            };
            var rows = new List<(int lineNo, int bar, string[] slots)>();
            var speeds = new List<(double beat, double mult, string targets, int lineNo)>();
            var laneLines = new List<Line>();
            var groupLines = new List<Line>();
            var motionLines = new List<Line>();

            var lines = text.Split('\n');
            for (int i = 0; i < lines.Length; i++)
            {
                string line = StripComment(lines[i]);
                if (line.Length == 0) continue;

                int lineNo = i + 1;
                var words = line.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
                var entry = new Line { No = lineNo, Words = words };
                switch (words[0])
                {
                    case "title":
                    case "artist":
                    case "music":
                        if (words.Length < 2) throw Error(lineNo, $"{words[0]} のあとに名前を書きます");
                        continue;
                    case "preview":
                        if (words.Length != 4 || !TryParsePreview(words, out _, out _))
                            throw Error(lineNo, "preview は「preview 小節 16分の位置 長さ」で書きます（長さは正の数）");
                        continue;
                    case "difficulty":
                        if (words.Length != 2 || !TryParseDifficulty(words[1], out _))
                            throw Error(lineNo, "difficulty は easy / normal / hard のどれかで書きます");
                        continue;
                    case "level":
                        if (words.Length != 2 || !TryParseLevel(words[1], out _))
                            throw Error(lineNo, "level は 1〜10.9 を 0.1 刻みで書きます（例 7、7.5、10.9）");
                        continue;
                    case "bpm":
                        chart.Bpm = ParseDouble(line.Substring(3), lineNo);
                        if (chart.Bpm <= 0) throw Error(lineNo, "bpm は正の数で書きます");
                        continue;
                    case "offset":
                        chart.Offset = ParseDouble(line.Substring(6), lineNo);
                        continue;
                    case "speed":
                    {
                        // speed <小節> <16分の位置> <倍率> [<対象>]
                        if (words.Length != 4 && words.Length != 5) throw Error(lineNo, "speed は「speed 小節 16分の位置 倍率 [対象]」で書きます");
                        double at = ParseDouble(words[1], lineNo) * 4 + ParseDouble(words[2], lineNo) / 4;
                        speeds.Add((at, ParseDouble(words[3], lineNo), words.Length == 5 ? words[4] : null, lineNo));
                        continue;
                    }
                    case "lane":
                        laneLines.Add(entry);
                        continue;
                    case "group":
                        groupLines.Add(entry);
                        continue;
                    case "pos":
                    case "wave":
                    case "jitter":
                        motionLines.Add(entry);
                        continue;
                }
                if (Array.IndexOf(PropNames, words[0]) >= 0)
                {
                    motionLines.Add(entry);
                    continue;
                }

                int colon = line.IndexOf(':');
                if (colon < 0) throw Error(lineNo, "「小節: スロット…」の形式ではありません");
                var slots = line.Substring(colon + 1).Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
                if (slots.Length == 0) throw Error(lineNo, "スロットがありません");
                foreach (var barText in line.Substring(0, colon).Split(','))
                {
                    if (!int.TryParse(barText.Trim(), out int bar) || bar < 0)
                        throw Error(lineNo, $"小節番号 '{barText.Trim()}' が不正です");
                    rows.Add((lineNo, bar, slots));
                }
            }

            double beatSec = 60.0 / chart.Bpm;
            var layout = new StageLayout(chart.Offset);
            var builder = new LayoutBuilder(chart, layout, beatSec / 4);
            builder.AddLanes(laneLines);
            builder.AddGroups(groupLines);
            foreach (var line in motionLines) builder.AddMotion(line);
            layout.Finish();
            chart.Layout = layout;

            // 対象のない速度変化は全レーンに、対象のあるものはそのレーンだけにかかり、両方を掛け合わせる
            var laneSpeeds = new List<SpeedChange>[chart.Lanes.Count];
            for (int i = 0; i < laneSpeeds.Length; i++) laneSpeeds[i] = new List<SpeedChange>();
            foreach (var (beat, mult, targets, lineNo) in speeds)
            {
                var change = new SpeedChange { Time = chart.Offset + beat * beatSec, Multiplier = mult };
                if (targets == null) chart.SpeedChanges.Add(change);
                else foreach (int lane in builder.ResolveLanes(targets, lineNo)) laneSpeeds[lane].Add(change);
            }
            // OrderBy は安定なので、同じ時刻は書いた順のまま（後に書いたほうが勝つ）
            SortByTime(chart.SpeedChanges);
            var globalTrack = new ScrollTrack(chart.SpeedChanges);
            chart.LaneScroll = new ScrollTrack[chart.Lanes.Count];
            for (int i = 0; i < laneSpeeds.Length; i++)
            {
                SortByTime(laneSpeeds[i]);
                chart.LaneScroll[i] = laneSpeeds[i].Count == 0 ? globalTrack : new ScrollTrack(ScrollTrack.Combine(chart.SpeedChanges, laneSpeeds[i]));
            }
            foreach (var (lineNo, bar, slots) in rows)
            {
                double slotBeats = 4.0 / slots.Length;
                for (int s = 0; s < slots.Length; s++)
                {
                    if (slots[s] == ".") continue;
                    double beat = bar * 4 + s * slotBeats;
                    foreach (var item in slots[s].Split('+'))
                        chart.Notes.Add(ParseItem(builder, item, beat, slotBeats, beatSec, chart.Offset, lineNo));
                }
            }

            chart.Notes.Sort((a, b) => a.Time.CompareTo(b.Time));
            return chart;
        }

        private static void SortByTime(List<SpeedChange> list)
        {
            var sorted = list.OrderBy(c => c.Time).ToList();
            list.Clear();
            list.AddRange(sorted);
        }

        private static Note ParseItem(LayoutBuilder builder, string item, double beat, double slotBeats, double beatSec, double offset, int lineNo)
        {
            var m = ItemPattern.Match(item);
            if (!m.Success) throw Error(lineNo, $"ノーツ '{item}' が読めません");
            int lane = builder.Lane(CanonicalName(m.Groups[1].Value, lineNo), lineNo);

            var note = new Note
            {
                Kind = m.Groups[3].Success ? NoteKind.PNote : NoteKind.Tap,
                Lane = lane,
                Time = offset + beat * beatSec,
                Combo = m.Groups[4].Success ? long.Parse(m.Groups[4].Value, CultureInfo.InvariantCulture) : 1,
            };
            if (m.Groups[2].Success)
            {
                int length = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
                if (length <= 0) throw Error(lineNo, $"'{item}' の長さが 0 です");
                note.Kind = NoteKind.Hold;
                note.EndTime = note.Time + length * slotBeats * beatSec;
                note.TickInterval = HoldTickBeats * beatSec;
            }
            return note;
        }

        // d-<組>-<キー> / d-<キー> / a-<番号>。組・キー・番号は 1 始まり
        private struct LaneName
        {
            public bool Any;
            public int Set;
            public int Key;
            public int Number;

            public override string ToString() => Any ? $"a-{Number}" : $"d-{Set}-{Key}";
        }

        private static LaneName ParseLaneName(string text, int lineNo)
        {
            var m = LaneNamePattern.Match(text);
            if (!m.Success) throw Error(lineNo, $"レーン '{text}' が読めません（d-1, d-2-3, a-12 のように書きます）");
            if (m.Groups[3].Success)
            {
                int n = ParseInt(m.Groups[3].Value);
                if (n < 1 || n > MaxAnyLanes) throw Error(lineNo, $"レーン '{text}' の番号は 1〜{MaxAnyLanes} で書きます");
                return new LaneName { Any = true, Number = n };
            }
            int set = m.Groups[2].Success ? ParseInt(m.Groups[1].Value) : 1;
            int key = ParseInt(m.Groups[m.Groups[2].Success ? 2 : 1].Value);
            if (set < 1 || set > MaxSets) throw Error(lineNo, $"レーン '{text}' の組は 1〜{MaxSets} で書きます");
            if (key < MinKey || key > MaxKey) throw Error(lineNo, $"レーン '{text}' のキーは {MinKey}〜{MaxKey} で書きます");
            return new LaneName { Set = set, Key = key };
        }

        private static string CanonicalName(string text, int lineNo) => ParseLaneName(text, lineNo).ToString();

        // d-1..d-4,a-1..a-12,a-20 のようなレーンの並び。正規の名前（d-<組>-<キー> / a-<番号>）で返す
        private static List<string> ParseLanes(string spec, int lineNo)
        {
            var list = new List<string>();
            void Add(LaneName n)
            {
                string s = n.ToString();
                if (!list.Contains(s)) list.Add(s);
            }
            foreach (var part in spec.Split(','))
            {
                int dots = part.IndexOf("..", StringComparison.Ordinal);
                if (dots < 0)
                {
                    Add(ParseLaneName(part, lineNo));
                    continue;
                }
                var from = ParseLaneName(part.Substring(0, dots), lineNo);
                var to = ParseLaneName(part.Substring(dots + 2), lineNo);
                if (from.Any != to.Any) throw Error(lineNo, $"範囲 '{part}' の両端は同じ種類のレーンにします");
                if (from.Any)
                {
                    if (from.Number > to.Number) throw Error(lineNo, $"範囲 '{part}' が逆向きです");
                    for (int n = from.Number; n <= to.Number; n++) Add(new LaneName { Any = true, Number = n });
                    continue;
                }
                if (from.Set > to.Set || (from.Set == to.Set && from.Key > to.Key)) throw Error(lineNo, $"範囲 '{part}' が逆向きです");
                // 組をまたぐ範囲では、各組のキーを 1〜4 で並べる。始まりが 0 なら各組 0 から、終わりが 5 なら各組 5 まで
                int low = from.Key == MinKey ? MinKey : StandardKeyFirst, high = to.Key == MaxKey ? MaxKey : StandardKeyLast;
                for (int set = from.Set; set <= to.Set; set++)
                {
                    int first = set == from.Set ? from.Key : low, last = set == to.Set ? to.Key : high;
                    for (int key = first; key <= last; key++) Add(new LaneName { Set = set, Key = key });
                }
            }
            return list;
        }

        // lane / group / 動きの行から StageLayout を組み立てる
        private sealed class LayoutBuilder
        {
            private readonly Dictionary<string, int> _laneIndex = new Dictionary<string, int>();
            private readonly Dictionary<string, int> _groupIndex = new Dictionary<string, int>();
            private readonly Chart _chart;
            private readonly StageLayout _layout;
            private readonly double _sixteenth;

            public LayoutBuilder(Chart chart, StageLayout layout, double sixteenth)
            {
                _chart = chart;
                _layout = layout;
                _sixteenth = sixteenth;
            }

            public void AddLanes(List<Line> lines)
            {
                if (lines.Count == 0)
                {
                    // lane 行のない譜面は標準の4レーン d-1..d-4
                    for (int k = 0; k < DefaultLaneX.Length; k++)
                    {
                        var node = AddLane(new LaneName { Set = 1, Key = StandardKeyFirst + k }, StageLayout.DefaultLaneWidth);
                        node.Initial[(int)LayoutProp.X] = DefaultLaneX[k];
                        node.Initial[(int)LayoutProp.Y] = DefaultJudgeY;
                    }
                    return;
                }
                foreach (var line in lines)
                {
                    // lane <レーン> [width <幅>]
                    var w = line.Words;
                    if (w.Length != 2 && (w.Length != 4 || w[2] != "width"))
                        throw Error(line.No, "lane は「lane レーン」か「lane レーン width 幅」で書きます");
                    float width = w.Length == 4 ? (float)ParseDouble(w[3], line.No) : StageLayout.DefaultLaneWidth;
                    foreach (var name in ParseLanes(w[1], line.No))
                    {
                        if (_laneIndex.ContainsKey(name)) throw Error(line.No, $"レーン '{name}' が2回宣言されています");
                        AddLane(ParseLaneName(name, line.No), width);
                    }
                }
            }

            private LayoutNode AddLane(LaneName name, float width)
            {
                string canonical = name.ToString();
                _laneIndex[canonical] = _chart.Lanes.Count;
                _chart.Lanes.Add(new LaneDef { Name = canonical, Key = name.Any ? LaneDef.AnyKey : name.Key, Width = width });
                var node = new LayoutNode();
                _layout.Lanes.Add(node);
                return node;
            }

            public int Lane(string canonical, int lineNo)
            {
                if (!_laneIndex.TryGetValue(canonical, out int lane))
                    throw Error(lineNo, $"レーン '{canonical}' は lane 行で宣言されていません");
                return lane;
            }

            public void AddGroups(List<Line> lines)
            {
                foreach (var line in lines)
                {
                    // group <名前> [<レーン>] [in <親グループ>]
                    var w = line.Words;
                    if (w.Length < 2 || !GroupName.IsMatch(w[1]))
                        throw Error(line.No, "グループ名は英字で始まる2文字以上の英数字で書きます");
                    if (_groupIndex.ContainsKey(w[1])) throw Error(line.No, $"グループ '{w[1]}' が2回宣言されています");
                    var group = new LayoutNode();
                    int index = _layout.Groups.Count;
                    int next = 2;
                    var members = new List<string>();
                    if (next < w.Length && w[next] != "in") members = ParseLanes(w[next++], line.No);
                    if (next < w.Length)
                    {
                        if (w[next] != "in" || next + 2 != w.Length) throw Error(line.No, "group の最後は「in 親グループ」だけ書けます");
                        if (!_groupIndex.TryGetValue(w[next + 1], out group.Parent))
                            throw Error(line.No, $"親グループ '{w[next + 1]}' はこの行より前に宣言してください");
                    }
                    foreach (var name in members)
                    {
                        var lane = _layout.Lanes[Lane(name, line.No)];
                        if (lane.Parent >= 0) throw Error(line.No, $"レーン '{name}' はすでに別のグループに入っています");
                        lane.Parent = index;
                    }
                    _groupIndex[w[1]] = index;
                    _layout.Groups.Add(group);
                }
            }

            public void AddMotion(Line line)
            {
                var w = line.Words;
                if (w[0] == "wave" || w[0] == "jitter")
                {
                    AddWave(line);
                    return;
                }
                // <値> <対象> [<小節> <16分の位置> <長さ>] <値…> [イージング]
                if (w.Length < 3) throw Error(line.No, $"{w[0]} の書き方が足りません");
                bool pos = w[0] == "pos";
                int valueCount = pos ? 2 : 1;
                var targets = ParseTargets(w[1], line.No);
                int rest = w.Length - 2;
                var ease = Ease.Linear;
                if (rest == 4 + valueCount)
                {
                    ease = ParseEase(w[w.Length - 1], line.No);
                    rest--;
                }
                var props = pos ? new[] { LayoutProp.X, LayoutProp.Y } : new[] { (LayoutProp)Array.IndexOf(PropNames, w[0]) };
                if (rest == valueCount)
                {
                    for (int v = 0; v < valueCount; v++)
                    {
                        var values = ParseValues(w[2 + v], targets.Count, line.No);
                        for (int i = 0; i < targets.Count; i++) targets[i].Initial[(int)props[v]] = values[i];
                    }
                    return;
                }
                if (rest != 3 + valueCount)
                    throw Error(line.No, $"{w[0]} は「{w[0]} 対象 値」か「{w[0]} 対象 小節 16分の位置 長さ 値 [イージング]」で書きます");
                double start = Time(w[2], w[3], line.No);
                double length = ParseDouble(w[4], line.No);
                if (length < 0) throw Error(line.No, "長さが負です");
                for (int v = 0; v < valueCount; v++)
                {
                    var values = ParseValues(w[5 + v], targets.Count, line.No);
                    for (int i = 0; i < targets.Count; i++)
                    {
                        targets[i].Tweens[(int)props[v]].Add(new Tween
                        {
                            Start = start,
                            End = start + length * _sixteenth,
                            To = values[i],
                            Ease = ease,
                        });
                    }
                }
            }

            private void AddWave(Line line)
            {
                // wave|jitter <対象> <値> <小節> <16分の位置> <長さ> <振幅> <周期> [オプション…]
                var w = line.Words;
                bool jitter = w[0] == "jitter";
                if (w.Length < 8 || (w.Length - 8) % 2 != 0)
                    throw Error(line.No, $"{w[0]} は「{w[0]} 対象 値 小節 16分の位置 長さ 振幅 周期」のあとに「名前 値」の組を書きます");
                var targets = ParseTargets(w[1], line.No);
                int prop = Array.IndexOf(PropNames, w[2]);
                if (prop < 0) throw Error(line.No, $"'{w[2]}' は揺らせる値ではありません（x y rot scale sy alpha）");
                double start = Time(w[3], w[4], line.No);
                double end = start + ParseDouble(w[5], line.No) * _sixteenth;
                var amps = ParseValues(w[6], targets.Count, line.No);
                double period = ParseDouble(w[7], line.No) * _sixteenth;
                if (period <= 0) throw Error(line.No, "周期は正の数で書きます");
                double phase = 0, step = 0, fade = 0;
                int seed = 0;
                var shape = jitter ? WaveShape.Jitter : WaveShape.Sin;
                for (int k = 8; k < w.Length; k += 2)
                {
                    string value = w[k + 1];
                    switch (w[k])
                    {
                        case "phase" when !jitter: phase = ParseDouble(value, line.No); break;
                        case "step" when !jitter: step = ParseDouble(value, line.No); break;
                        case "fade": fade = ParseDouble(value, line.No) * _sixteenth; break;
                        case "seed" when jitter: seed = (int)ParseDouble(value, line.No); break;
                        case "shape" when !jitter:
                            if (value == "pulse") shape = WaveShape.Pulse;
                            else if (value != "sin") throw Error(line.No, $"shape '{value}' はありません（sin pulse）");
                            break;
                        default: throw Error(line.No, $"{w[0]} に '{w[k]}' は書けません");
                    }
                }
                for (int i = 0; i < targets.Count; i++)
                {
                    targets[i].Waves.Add(new Wave
                    {
                        Prop = (LayoutProp)prop,
                        Shape = shape,
                        Start = start,
                        End = end,
                        Fade = fade,
                        Period = period,
                        Phase = phase + i * step,
                        Amp = amps[i],
                        Seed = seed + i,
                    });
                }
            }

            private double Time(string bar, string pos, int lineNo) =>
                _chart.Offset + (ParseDouble(bar, lineNo) * 16 + ParseDouble(pos, lineNo)) * _sixteenth;

            // 対象の並びが指すレーンの番号。グループはその中（入れ子のグループも含む）のレーン
            public List<int> ResolveLanes(string spec, int lineNo)
            {
                var result = new List<int>();
                foreach (var part in spec.Split(','))
                {
                    if (part.IndexOf('-') < 0)
                    {
                        if (!_groupIndex.TryGetValue(part, out int group)) throw Error(lineNo, $"グループ '{part}' は宣言されていません");
                        for (int i = 0; i < _layout.Lanes.Count; i++)
                            if (InGroup(_layout.Lanes[i], group) && !result.Contains(i)) result.Add(i);
                        continue;
                    }
                    foreach (var name in ParseLanes(part, lineNo))
                    {
                        int lane = Lane(name, lineNo);
                        if (!result.Contains(lane)) result.Add(lane);
                    }
                }
                return result;
            }

            private bool InGroup(LayoutNode node, int group)
            {
                for (int g = node.Parent; g >= 0; g = _layout.Groups[g].Parent)
                    if (g == group) return true;
                return false;
            }

            // d-1..d-4,main のような対象の並び。`-` を含まないものはグループ名
            private List<LayoutNode> ParseTargets(string spec, int lineNo)
            {
                var nodes = new List<LayoutNode>();
                foreach (var part in spec.Split(','))
                {
                    if (part.IndexOf('-') < 0)
                    {
                        if (!_groupIndex.TryGetValue(part, out int group)) throw Error(lineNo, $"グループ '{part}' は宣言されていません");
                        Add(nodes, _layout.Groups[group]);
                        continue;
                    }
                    foreach (var name in ParseLanes(part, lineNo))
                        Add(nodes, _layout.Lanes[Lane(name, lineNo)]);
                }
                return nodes;
            }

            private static void Add(List<LayoutNode> nodes, LayoutNode node)
            {
                if (!nodes.Contains(node)) nodes.Add(node);
            }
        }

        private static int ParseInt(string s) =>
            int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out int v) ? v : int.MaxValue;

        private static float[] ParseValues(string spec, int count, int lineNo)
        {
            var parts = spec.Split(',');
            if (parts.Length != 1 && parts.Length != count)
                throw Error(lineNo, $"値の数（{parts.Length}）が対象の数（{count}）と合いません");
            var values = new float[count];
            for (int i = 0; i < count; i++)
                values[i] = (float)ParseDouble(parts[parts.Length == 1 ? 0 : i], lineNo);
            return values;
        }

        private static Ease ParseEase(string name, int lineNo)
        {
            foreach (Ease e in Enum.GetValues(typeof(Ease)))
                if (string.Equals(e.ToString(), name, StringComparison.OrdinalIgnoreCase))
                    return e;
            throw Error(lineNo, $"イージング '{name}' はありません");
        }

        private static double ParseDouble(string s, int lineNo)
        {
            if (!double.TryParse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out double v))
                throw Error(lineNo, $"数値 '{s.Trim()}' が読めません");
            return v;
        }

        private static FormatException Error(int lineNo, string message) =>
            new FormatException($"譜面 {lineNo} 行目: {message}");
    }
}
