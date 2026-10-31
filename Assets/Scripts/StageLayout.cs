using System;
using System.Collections.Generic;
using System.Linq;
using UnityEngine;

namespace Nolane
{
    // レーンとグループの動き。譜面の lane / group / x y rot scale sy alpha pos / wave / jitter 行から作る。
    // 書式は Docs/ChartFormat.md
    public enum LayoutProp
    {
        X,
        Y,
        Rot,
        Scale,
        ScaleY,
        Alpha,
    }

    public enum Ease
    {
        Linear,
        Smooth,
        SineIn,
        SineOut,
        SineInOut,
        QuadIn,
        QuadOut,
        QuadInOut,
        CubicIn,
        CubicOut,
        CubicInOut,
        ExpoIn,
        ExpoOut,
        BackIn,
        BackOut,
        ElasticOut,
    }

    public enum WaveShape
    {
        Sin,
        Pulse,
        Jitter,
    }

    // Start から End にかけて From から To へ変える。From は前の変化から求める
    public struct Tween
    {
        public double Start;
        public double End;
        public float From;
        public float To;
        public Ease Ease;
    }

    // 区間の間、値に足す周期的な揺れ。Period は秒、Phase は度
    public sealed class Wave
    {
        public LayoutProp Prop;
        public WaveShape Shape;
        public double Start;
        public double End;
        public double Fade;
        public double Period;
        public double Phase;
        public float Amp;
        public int Seed;
    }

    // レーンまたはグループ。Parent はグループの番号（なければ -1）
    public sealed class LayoutNode
    {
        public int Parent = -1;
        public readonly float[] Initial = { 0, 0, 0, 1, 1, 1 };
        public readonly List<Tween>[] Tweens = new List<Tween>[StageLayout.PropCount];
        public readonly List<Wave> Waves = new List<Wave>();

        public LayoutNode()
        {
            for (int i = 0; i < Tweens.Length; i++) Tweens[i] = new List<Tween>();
        }
    }

    public sealed class StageLayout
    {
        public const int PropCount = 6;
        public const float DefaultLaneWidth = 1.4f;

        public readonly List<LayoutNode> Lanes = new List<LayoutNode>();
        public readonly List<LayoutNode> Groups = new List<LayoutNode>();

        // 揺れの位相の基準（小節 0 の頭の秒）
        private readonly double _origin;

        public StageLayout(double origin)
        {
            _origin = origin;
        }

        // 変化を時刻順に並べ、それぞれの開始値を求める。読み込みの最後に1回呼ぶ
        public void Finish()
        {
            foreach (var node in AllNodes())
            {
                for (int p = 0; p < PropCount; p++)
                {
                    var list = node.Tweens[p];
                    // OrderBy は安定なので、同時刻は書いた順のまま（後に書いたほうが勝つ）
                    var sorted = list.OrderBy(tw => tw.Start).ToList();
                    list.Clear();
                    list.AddRange(sorted);
                    for (int i = 0; i < list.Count; i++)
                    {
                        var tween = list[i];
                        tween.From = ValueAt(list, i, node.Initial[p], tween.Start);
                        list[i] = tween;
                    }
                }
            }
        }

        private IEnumerable<LayoutNode> AllNodes()
        {
            foreach (var n in Lanes) yield return n;
            foreach (var n in Groups) yield return n;
        }

        public LaneState Evaluate(int lane, double t)
        {
            var node = Lanes[lane];
            var state = Local(node, t);
            for (int g = node.Parent; g >= 0; g = Groups[g].Parent)
                state = Compose(Local(Groups[g], t), state);
            state.Alpha = Mathf.Clamp01(state.Alpha);
            return state;
        }

        // 親の中での状態 child を、親の外から見た状態にする
        private static LaneState Compose(LaneState parent, LaneState child)
        {
            var offset = new Vector2(child.Position.x * parent.Scale, child.Position.y * parent.Scale * parent.ScaleY);
            float r = parent.Rotation * Mathf.Deg2Rad;
            float c = Mathf.Cos(r), s = Mathf.Sin(r);
            return new LaneState
            {
                Position = parent.Position + new Vector2(offset.x * c - offset.y * s, offset.x * s + offset.y * c),
                Rotation = parent.Rotation + (parent.ScaleY < 0 ? -child.Rotation : child.Rotation),
                Scale = parent.Scale * child.Scale,
                ScaleY = parent.ScaleY * child.ScaleY,
                Alpha = parent.Alpha * child.Alpha,
            };
        }

        private LaneState Local(LayoutNode node, double t)
        {
            Span<float> v = stackalloc float[PropCount];
            for (int p = 0; p < PropCount; p++)
                v[p] = ValueAt(node.Tweens[p], node.Tweens[p].Count, node.Initial[p], t);
            foreach (var w in node.Waves)
                v[(int)w.Prop] += WaveValue(w, t);
            return new LaneState
            {
                Position = new Vector2(v[0], v[1]),
                Rotation = v[2],
                Scale = v[3],
                ScaleY = v[4],
                Alpha = v[5],
            };
        }

        // 先頭から count 個の変化だけを見たときの時刻 t の値
        private static float ValueAt(List<Tween> list, int count, float initial, double t)
        {
            int lo = 0, hi = count - 1, found = -1;
            while (lo <= hi)
            {
                int mid = (lo + hi) / 2;
                if (list[mid].Start <= t)
                {
                    found = mid;
                    lo = mid + 1;
                }
                else hi = mid - 1;
            }
            if (found < 0) return initial;
            var tween = list[found];
            if (t >= tween.End) return tween.To;
            double p = (t - tween.Start) / (tween.End - tween.Start);
            return tween.From + (tween.To - tween.From) * (float)Apply(tween.Ease, p);
        }

        private float WaveValue(Wave w, double t)
        {
            if (t < w.Start || t >= w.End) return 0;
            double env = 1;
            if (w.Fade > 0) env = Smooth(w.Start, w.Start + w.Fade, t) * (1 - Smooth(w.End - w.Fade, w.End, t));
            double cycles = (t - _origin) / w.Period + w.Phase / 360.0;
            double value;
            switch (w.Shape)
            {
                case WaveShape.Pulse:
                    value = Math.Exp(-6 * (cycles - Math.Floor(cycles)));
                    break;
                case WaveShape.Jitter:
                {
                    double n = Math.Floor(cycles);
                    double e = Smooth(0, 0.25, cycles - n);
                    double from = Hash(n - 1, w.Seed), to = Hash(n, w.Seed);
                    value = from + (to - from) * e;
                    break;
                }
                default:
                    value = Math.Sin(cycles * 2 * Math.PI);
                    break;
            }
            return (float)(w.Amp * env * value);
        }

        public static double Smooth(double edge0, double edge1, double x)
        {
            double t = Math.Max(0, Math.Min(1, (x - edge0) / (edge1 - edge0)));
            return t * t * (3 - 2 * t);
        }

        // 周期ごとに変わる -1..1 の擬似乱数
        public static double Hash(double n, int seed)
        {
            double v = Math.Sin(n * 12.9898 + seed * 78.233) * 43758.5453;
            return (v - Math.Floor(v)) * 2 - 1;
        }

        public static double Apply(Ease ease, double p)
        {
            const double c1 = 1.70158, c3 = c1 + 1, c4 = 2 * Math.PI / 3;
            switch (ease)
            {
                case Ease.Smooth: return p * p * (3 - 2 * p);
                case Ease.SineIn: return 1 - Math.Cos(p * Math.PI / 2);
                case Ease.SineOut: return Math.Sin(p * Math.PI / 2);
                case Ease.SineInOut: return -(Math.Cos(Math.PI * p) - 1) / 2;
                case Ease.QuadIn: return p * p;
                case Ease.QuadOut: return 1 - (1 - p) * (1 - p);
                case Ease.QuadInOut: return p < 0.5 ? 2 * p * p : 1 - Math.Pow(-2 * p + 2, 2) / 2;
                case Ease.CubicIn: return p * p * p;
                case Ease.CubicOut: return 1 - Math.Pow(1 - p, 3);
                case Ease.CubicInOut: return p < 0.5 ? 4 * p * p * p : 1 - Math.Pow(-2 * p + 2, 3) / 2;
                case Ease.ExpoIn: return p <= 0 ? 0 : Math.Pow(2, 10 * p - 10);
                case Ease.ExpoOut: return p >= 1 ? 1 : 1 - Math.Pow(2, -10 * p);
                case Ease.BackIn: return c3 * p * p * p - c1 * p * p;
                case Ease.BackOut: return 1 + c3 * Math.Pow(p - 1, 3) + c1 * Math.Pow(p - 1, 2);
                case Ease.ElasticOut:
                    return p <= 0 ? 0 : p >= 1 ? 1 : Math.Pow(2, -10 * p) * Math.Sin((p * 10 - 0.75) * c4) + 1;
                default: return p;
            }
        }
    }
}
