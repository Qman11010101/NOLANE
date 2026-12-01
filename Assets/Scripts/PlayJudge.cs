using System;
using System.Collections.Generic;

namespace Nolane
{
    public enum Grade
    {
        None,
        PerfectPlus,
        Perfect,
        Great,
        Good,
        Miss,
    }

    public enum PointKind
    {
        // TAP と HOLD 始点: 新規押下の時刻で5段階判定。Pノーツ: 押せば PERFECT+、押さなければ MISS
        Press,
        // HOLD 途中判定点: その時刻に押していれば最高判定
        Held,
    }

    public sealed class JudgePoint
    {
        public PointKind Kind;
        public Note Note;
        public int Lane;
        public double Time;
        public long Combo;
        public double Weight;
        public ComboGroup Group;
        public Grade Result;
        public double Delta;
    }

    // 同一判定時刻の判定点の集まり。全て確定してからコンボへ反映し、MISS を優先する。
    public sealed class ComboGroup
    {
        public int Remaining;
        public long ComboSum;
        public bool HasMiss;
    }

    public sealed class PlayJudge
    {
        // 判定幅（秒）。仕様上は「やや緩め」でプレイテストにより決定。
        public const double PerfectPlusWindow = 0.025;
        public const double PerfectWindow = 0.050;
        public const double GreatWindow = 0.090;
        public const double GoodWindow = 0.130;

        // GREAT・GOOD の配点倍率は未確定のため仮の値
        public const double GreatRate = 0.7;
        public const double GoodRate = 0.4;

        // 極端に大きなコンボを扱うため long
        public long Combo { get; private set; }
        public long MaxCombo { get; private set; }
        public double Score { get; private set; }
        public readonly Dictionary<Grade, int> Counts = new Dictionary<Grade, int>();
        public readonly List<JudgePoint> Points = new List<JudgePoint>();

        public event Action<JudgePoint> Judged;

        private readonly Chart _chart;
        private readonly Queue<ComboGroup> _pendingComboGroups = new Queue<ComboGroup>();
        private int _firstUnresolved;

        public PlayJudge(Chart chart)
        {
            _chart = chart;
            foreach (Grade g in Enum.GetValues(typeof(Grade)))
                Counts[g] = 0;
            BuildPoints();
        }

        public bool AllResolved => _firstUnresolved >= Points.Count;

        private void BuildPoints()
        {
            foreach (var note in _chart.Notes)
            {
                switch (note.Kind)
                {
                    case NoteKind.Tap:
                    case NoteKind.PNote:
                        Add(note, PointKind.Press, note.Time, note.Combo);
                        break;
                    case NoteKind.Hold:
                        // 判定点は始点と途中判定点のみ。末尾（終点）の判定は設けない
                        var times = new List<double> { note.Time };
                        for (double t = note.Time + note.TickInterval; t < note.EndTime - 1e-6; t += note.TickInterval)
                            times.Add(t);
                        // 各判定点がコンボ増加量を全量加算する（仕様の「分割」は撤回）
                        for (int i = 0; i < times.Count; i++)
                            Add(note, i == 0 ? PointKind.Press : PointKind.Held, times[i], note.Combo);
                        break;
                }
            }

            Points.Sort((a, b) => a.Time.CompareTo(b.Time));

            // 配点枠: 両方あれば専用90%・任意10%、片方だけなら100%
            int dedicated = 0, any = 0;
            foreach (var p in Points)
            {
                if (IsAnyLane(p.Lane)) any++;
                else dedicated++;
            }
            double dedicatedShare = any == 0 ? 100 : dedicated == 0 ? 0 : 90;
            double anyShare = 100 - dedicatedShare;
            foreach (var p in Points)
                p.Weight = IsAnyLane(p.Lane) ? anyShare / any : dedicatedShare / dedicated;

            // Points は譜面時刻順。同じミリ秒の点をまとめ、この順でコンボに反映する。
            ComboGroup group = null;
            long previousTimeMs = 0;
            foreach (var p in Points)
            {
                long timeMs = (long)Math.Round(p.Time * 1000);
                if (group == null || timeMs != previousTimeMs)
                {
                    group = new ComboGroup();
                    _pendingComboGroups.Enqueue(group);
                    previousTimeMs = timeMs;
                }
                group.Remaining++;
                p.Group = group;
            }
        }

        private JudgePoint Add(Note note, PointKind kind, double time, long combo)
        {
            var p = new JudgePoint { Kind = kind, Note = note, Lane = note.Lane, Time = time, Combo = combo };
            Points.Add(p);
            return p;
        }

        public bool IsAnyLane(int lane) => _chart.Lanes[lane].Key == LaneDef.AnyKey;

        // 任意キーレーンは専用キーを含むどの入力にも反応する
        private bool LaneAccepts(int lane, int key)
        {
            int laneKey = _chart.Lanes[lane].Key;
            return laneKey == LaneDef.AnyKey || laneKey == key;
        }

        // 時間経過による確定。isLaneHeld はそのレーンに対応するキーが押されているか。
        public void Update(double now, Func<int, bool> isLaneHeld)
        {
            for (int i = _firstUnresolved; i < Points.Count; i++)
            {
                var p = Points[i];
                if (p.Time - GoodWindow > now)
                    break;
                if (p.Result != Grade.None)
                    continue;

                switch (p.Kind)
                {
                    case PointKind.Press:
                        if (now > p.Time + GoodWindow)
                            Resolve(p, Grade.Miss, now - p.Time);
                        break;
                    case PointKind.Held:
                        if (now >= p.Time)
                            Resolve(p, isLaneHeld(p.Lane) ? Grade.PerfectPlus : Grade.Miss, 0);
                        break;
                }
            }
            AdvanceCursor();
        }

        // 新規押下。key は専用キー番号、専用キー以外のキーは -2 など負の値（任意キーレーンのみ反応）。
        public void Press(int key, double now)
        {
            JudgePoint nearest = null;
            var candidates = new List<JudgePoint>();

            for (int i = _firstUnresolved; i < Points.Count; i++)
            {
                var p = Points[i];
                if (p.Time - GoodWindow > now)
                    break;
                if (p.Result != Grade.None || !LaneAccepts(p.Lane, key))
                    continue;

                if (p.Kind == PointKind.Press && Math.Abs(now - p.Time) <= GoodWindow)
                {
                    candidates.Add(p);
                    if (nearest == null || Distance(p, now) < Distance(nearest, now))
                        nearest = p;
                }
            }

            if (nearest != null)
            {
                Grade nearestGrade = GradeOf(now - nearest.Time);
                foreach (var p in candidates)
                {
                    double delta = now - p.Time;
                    bool sameTime = Math.Abs(p.Time - nearest.Time) < 0.0005;
                    // 異なる時刻のノーツは、両方が PERFECT+ の時間幅に入ったときだけ一緒に取る
                    bool sweep = nearestGrade == Grade.PerfectPlus && Math.Abs(delta) <= PerfectPlusWindow;
                    if (sameTime || sweep)
                        // Pノーツは判定幅内で押せばタイミングによらず PERFECT+
                        Resolve(p, p.Note.Kind == NoteKind.PNote ? Grade.PerfectPlus : GradeOf(delta), delta);
                }
            }
            AdvanceCursor();
        }

        // 押下の取得対象を選ぶときの距離。専用キーと任意キーのノーツが近接していたら、
        // 押したキーの専用キーノーツを優先する（任意キーノーツは同時刻か巻き込みで取れる）
        private const double AnyLaneBias = 0.03;

        private double Distance(JudgePoint p, double now) =>
            Math.Abs(now - p.Time) + (IsAnyLane(p.Lane) ? AnyLaneBias : 0);

        public static Grade GradeOf(double delta)
        {
            double d = Math.Abs(delta);
            if (d <= PerfectPlusWindow) return Grade.PerfectPlus;
            if (d <= PerfectWindow) return Grade.Perfect;
            if (d <= GreatWindow) return Grade.Great;
            if (d <= GoodWindow) return Grade.Good;
            return Grade.Miss;
        }

        private static double RateOf(Grade g)
        {
            switch (g)
            {
                case Grade.PerfectPlus:
                case Grade.Perfect: return 1;
                case Grade.Great: return GreatRate;
                case Grade.Good: return GoodRate;
                default: return 0;
            }
        }

        private void Resolve(JudgePoint p, Grade grade, double delta)
        {
            p.Result = grade;
            p.Delta = delta;
            Counts[grade]++;
            Score += p.Weight * RateOf(grade);

            var g = p.Group;
            g.Remaining--;
            if (grade == Grade.Miss) g.HasMiss = true;
            else g.ComboSum += p.Combo;
            // 後のノーツを先に取っても、手前の時刻が確定するまでコンボだけ保留する。
            while (_pendingComboGroups.Count > 0 && _pendingComboGroups.Peek().Remaining == 0)
            {
                var next = _pendingComboGroups.Dequeue();
                Combo = next.HasMiss ? 0 : Combo + next.ComboSum;
                MaxCombo = Math.Max(MaxCombo, Combo);
            }

            Judged?.Invoke(p);
        }

        private void AdvanceCursor()
        {
            while (_firstUnresolved < Points.Count && Points[_firstUnresolved].Result != Grade.None)
                _firstUnresolved++;
        }
    }
}
