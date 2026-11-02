using UnityEngine;

namespace Nolane
{
    // 曲選択のプレビュー。選んでいる曲のプレビュー区間をループする
    public sealed partial class NolaneGame
    {
        // 曲を次々に移るあいだは読み込まないよう、選んでからこの秒数たってから流す
        private const double PreviewDelay = 0.25;
        // 区間の折り返しはこの秒数前に予約する
        private const double PreviewLookAhead = 0.5;
        private const double PreviewFadeIn = 0.3;
        // これより短い区間は予約が追いつかないので、ここまで延ばす
        private const double MinPreviewLength = 1.0;
        private const float PreviewVolume = 0.75f;

        // 折り返しで途切れないよう、2つの音源を交互に dsp 時刻で予約する
        private readonly AudioSource[] _previewSources = new AudioSource[2];
        private int _previewTurn;
        // 流している（これから流す）曲。null なら次の更新で選び直す
        private Song _previewSong;
        private double _previewWantAt;
        private bool _previewRequested;
        private bool _previewPlaying;
        private double _previewFirstDsp;
        private double _previewNextDsp;
        private int _previewStartSample;
        private double _previewLength;

        private void SetupPreview()
        {
            for (int i = 0; i < _previewSources.Length; i++)
            {
                _previewSources[i] = gameObject.AddComponent<AudioSource>();
                _previewSources[i].playOnAwake = false;
            }
        }

        private void StopPreview()
        {
            foreach (var source in _previewSources)
            {
                source.Stop();
                source.clip = null;
            }
            _previewSong = null;
            _previewRequested = false;
            _previewPlaying = false;
        }

        private void UpdatePreview()
        {
            var song = _songs[_songIndex];
            if (song != _previewSong)
            {
                StopPreview();
                _previewSong = song;
                _previewWantAt = Time.unscaledTimeAsDouble + PreviewDelay;
            }
            if (!_previewRequested)
            {
                if (Time.unscaledTimeAsDouble < _previewWantAt) return;
                _previewRequested = true;
                AcquireClip(song.Music);
            }
            if (!_previewPlaying)
            {
                // 音声が読めない曲は無音のまま（プレイしようとしたときに知らせる）
                if (_clip == null || _clip.name != song.Music || _clip.loadState != AudioDataLoadState.Loaded) return;
                BeginPreview(song);
            }

            double dsp = AudioSettings.dspTime;
            if (_previewNextDsp - dsp < PreviewLookAhead) ScheduleLoop();
            float volume = PreviewVolume * Mathf.Clamp01((float)((dsp - _previewFirstDsp) / PreviewFadeIn));
            foreach (var source in _previewSources) source.volume = volume;
        }

        private void BeginPreview(Song song)
        {
            var info = song.Main.Info;
            double start = info.PreviewStart;
            if (start < 0 || start + MinPreviewLength > _clip.length) start = 0;
            _previewLength = System.Math.Min(System.Math.Max(info.PreviewLength, MinPreviewLength), _clip.length - start);
            _previewStartSample = (int)(start * _clip.frequency);
            _previewFirstDsp = _previewNextDsp = AudioSettings.dspTime + 0.1;
            _previewPlaying = true;
        }

        private void ScheduleLoop()
        {
            var source = _previewSources[_previewTurn];
            _previewTurn = 1 - _previewTurn;
            source.clip = _clip;
            source.timeSamples = _previewStartSample;
            source.PlayScheduled(_previewNextDsp);
            _previewNextDsp += _previewLength;
            source.SetScheduledEndTime(_previewNextDsp);
        }
    }
}
