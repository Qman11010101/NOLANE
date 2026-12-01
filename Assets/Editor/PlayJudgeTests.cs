using NUnit.Framework;

namespace Nolane.Tests
{
    public class PlayJudgeTests
    {
        private static PlayJudge Load(string chart)
        {
            return new PlayJudge(ChartLoader.Load("lane d-1..d-3,a-1..a-2\n" + chart, 4));
        }

        [Test]
        public void EarlierMissStartsANewComboForAnAlreadyJudgedHit()
        {
            // 同じキーの 1.6 秒を見逃し、1.7 秒を正確に押す。
            var judge = Load("bpm 150\n0: d-1\n1: d-1 d-1 . . . . . . . . . . . . . .");
            judge.Press(1, 0);
            JudgePoint lastJudged = null;
            judge.Judged += point => lastJudged = point;
            judge.Press(1, 1.7);

            Assert.That(lastJudged, Is.SameAs(judge.Points[2]));
            Assert.That(lastJudged.Result, Is.EqualTo(Grade.PerfectPlus));
            Assert.That(judge.Score, Is.EqualTo(200.0 / 3).Within(1e-8));
            Assert.That(judge.Combo, Is.EqualTo(1));

            judge.Update(1.731, lane => false);

            Assert.That(judge.AllResolved, Is.True);
            Assert.That(judge.Counts[Grade.Miss], Is.EqualTo(1));
            Assert.That(judge.Combo, Is.EqualTo(1));
            Assert.That(judge.MaxCombo, Is.EqualTo(1));
        }

        [Test]
        public void PartialChordResolvesBeforeFollowingTapAndHoldTick()
        {
            // 先頭の和音の片方が未確定の間に、50 ms の TAP と 100 ms の HOLD 途中判定が成功する。
            var judge = Load("bpm 300\n0: d-1+d-2h4 d-3x2 . . . . . . . . . . . . . .");
            judge.Press(2, 0);
            judge.Press(3, 0.05);
            judge.Update(0.101, lane => true);
            Assert.That(judge.Counts[Grade.PerfectPlus], Is.EqualTo(3));
            Assert.That(judge.Combo, Is.Zero);

            judge.Update(0.131, lane => true);

            Assert.That(judge.AllResolved, Is.True);
            Assert.That(judge.Counts[Grade.Miss], Is.EqualTo(1));
            Assert.That(judge.Combo, Is.EqualTo(3));
            Assert.That(judge.MaxCombo, Is.EqualTo(3));
        }

        [Test]
        public void MaximumIncludesTheStreakBeforeABufferedMiss()
        {
            var judge = Load("bpm 300\n0: d-2h3 d-1 d-3 d-3 . . . . . . . . . . . .");
            judge.Press(2, 0);
            judge.Press(3, 0.100);
            judge.Update(0.101, lane => false); // HOLD の途中判定を見逃す
            judge.Press(3, 0.150);
            judge.Press(1, 0.160); // 50 ms のノーツを受付内に拾い、保留分がすべて確定

            Assert.That(judge.AllResolved, Is.True);
            Assert.That(judge.Counts[Grade.Good], Is.EqualTo(1));
            Assert.That(judge.Counts[Grade.Miss], Is.EqualTo(1));
            Assert.That(judge.Combo, Is.EqualTo(1));
            Assert.That(judge.MaxCombo, Is.EqualTo(2));
        }

        [TestCase(0.020, 3, 100)] // 両方の時刻から 20 ms
        [TestCase(0.000, 1, 90)]  // ANY が 40 ms 離れている
        [TestCase(0.028, 1, 90)]  // 専用 Pノーツは取れるが、実際のずれは 28 ms
        public void SweepUsesBothTimingWindowsAndKeepsTheAnyScoreShare(double time, int hits, int score)
        {
            var judge = Load("bpm 375\n0: d-1p a-1p+a-2p . . . . . . . . . . . . . .");
            judge.Press(1, time);

            Assert.That(judge.Counts[Grade.PerfectPlus], Is.EqualTo(hits));
            Assert.That(judge.Combo, Is.EqualTo(hits));
            Assert.That(judge.Score, Is.EqualTo(score).Within(1e-8));
        }
    }
}
