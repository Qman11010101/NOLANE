using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.Networking;

namespace Nolane
{
    // 譜面・音声・ジャケットの読み込み元。
    // ビルドしたゲームは、実行ファイルの隣に Songs/Charts があればそこ（Songs/Charts, Songs/Music, Songs/Jackets）から読む。
    // 譜面エディタで書き換えた譜面は、ゲームを起動し直すと曲選択に出る。
    // Unity エディタで動かすときと、Songs がないときは Resources から読む
    public sealed partial class NolaneGame
    {
        private const string SongsFolder = "Songs";
        private static readonly string[] MusicExtensions = { ".wav", ".ogg", ".mp3" };
        private static readonly string[] JacketExtensions = { ".png", ".jpg", ".jpeg" };

        // 読み込み元の Songs フォルダ。Resources から読むときは null
        private string _songsDir;
        // Songs の音声を読み込んでいる途中の要求。読み終わると _clip に入れて null に戻す
        private UnityWebRequest _clipRequest;
        private string _clipRequestMusic;

        // ビルドしたゲームの Songs フォルダ（あるかどうかは問わない）。Unity エディタでは null
        private static string SongsDirOfBuild()
        {
            if (Application.isEditor) return null;
            // Windows では dataPath が <実行ファイルのフォルダ>/<名前>_Data
            var root = Path.GetDirectoryName(Application.dataPath);
            return root == null ? null : Path.Combine(root, SongsFolder);
        }

        // 譜面の置き場所（知らせる文に使う）
        private string ChartPlace => _songsDir != null
            ? Path.Combine(_songsDir, ChartFolder)
            : SongsDirOfBuild() is string dir ? Path.Combine(dir, ChartFolder) : $"Resources/{ChartFolder}";

        private string MusicPlace => _songsDir != null ? Path.Combine(_songsDir, MusicFolder) : $"Resources/{MusicFolder}";

        private List<ChartFile> LoadChartFiles()
        {
            var files = new List<ChartFile>();
            var dir = SongsDirOfBuild();
            if (dir != null && Directory.Exists(Path.Combine(dir, ChartFolder)))
            {
                _songsDir = dir;
                foreach (var path in Directory.GetFiles(Path.Combine(dir, ChartFolder)))
                {
                    if (!string.Equals(Path.GetExtension(path), ".txt", System.StringComparison.OrdinalIgnoreCase)) continue;
                    string text;
                    try
                    {
                        text = File.ReadAllText(path);
                    }
                    catch (System.Exception e) when (e is IOException || e is System.UnauthorizedAccessException)
                    {
                        Debug.LogWarning($"{path} を読めません: {e.Message}");
                        continue;
                    }
                    var name = Path.GetFileNameWithoutExtension(path);
                    files.Add(new ChartFile { Name = name, Text = text, Info = ChartLoader.ReadInfo(text, name) });
                }
                return files;
            }
            foreach (var asset in Resources.LoadAll<TextAsset>(ChartFolder))
                files.Add(new ChartFile { Name = asset.name, Text = asset.text, Info = ChartLoader.ReadInfo(asset.text, asset.name) });
            return files;
        }

        private static string FindFile(string dir, string name, string[] extensions)
        {
            foreach (var ext in extensions)
            {
                var path = Path.Combine(dir, name + ext);
                if (File.Exists(path)) return path;
            }
            return null;
        }

        private static AudioType AudioTypeOf(string path)
        {
            switch (Path.GetExtension(path).ToLowerInvariant())
            {
                case ".ogg": return AudioType.OGGVORBIS;
                case ".mp3": return AudioType.MPEG;
                default: return AudioType.WAV;
            }
        }

        // 曲の音声を _clip に読み込み始める（前の曲の音声は解放する）。見つからなければ false
        private bool AcquireClip(string music)
        {
            if (_songsDir == null)
            {
                var clip = Resources.Load<AudioClip>($"{MusicFolder}/{music}");
                if (clip == null) return false;
                if (_clip != null && _clip != clip) Resources.UnloadAsset(_clip);
                _clip = clip;
                if (_clip.loadState == AudioDataLoadState.Unloaded)
                    _clip.LoadAudioData();
                return true;
            }

            // 読み込み済みか、読み込んでいる途中ならそのまま
            if (_clipRequest != null ? _clipRequestMusic == music : _clip != null && _clip.name == music) return true;
            var path = FindFile(Path.Combine(_songsDir, MusicFolder), music, MusicExtensions);
            if (path == null) return false;
            ReleaseClip();
            _clipRequest = UnityWebRequestMultimedia.GetAudioClip(new System.Uri(path).AbsoluteUri, AudioTypeOf(path));
            ((DownloadHandlerAudioClip)_clipRequest.downloadHandler).streamAudio = false;
            _clipRequestMusic = music;
            _clipRequest.SendWebRequest();
            return true;
        }

        // Songs から読んだ音声と、読み込みの途中の要求を捨てる
        private void ReleaseClip()
        {
            if (_clipRequest != null)
            {
                _clipRequest.Dispose();
                _clipRequest = null;
            }
            if (_clip != null && _songsDir != null)
            {
                foreach (var source in _previewSources)
                    if (source != null && source.clip == _clip) source.clip = null;
                if (_audio != null && _audio.clip == _clip) _audio.clip = null;
                Destroy(_clip);
            }
            _clip = null;
        }

        // _clip の読み込みの状態。Songs の音声は読み終わってから _clip に入る
        private AudioDataLoadState ClipLoadState()
        {
            if (_clipRequest != null)
            {
                if (!_clipRequest.isDone) return AudioDataLoadState.Loading;
                var request = _clipRequest;
                _clipRequest = null;
                try
                {
                    if (request.result != UnityWebRequest.Result.Success)
                    {
                        Debug.LogWarning($"{_clipRequestMusic} の音声を読み込めません: {request.error}");
                        return AudioDataLoadState.Failed;
                    }
                    _clip = DownloadHandlerAudioClip.GetContent(request);
                    if (_clip == null) return AudioDataLoadState.Failed;
                    _clip.name = _clipRequestMusic;
                    if (_clip.loadState == AudioDataLoadState.Unloaded)
                        _clip.LoadAudioData();
                }
                finally
                {
                    request.Dispose();
                }
            }
            return _clip != null ? _clip.loadState : AudioDataLoadState.Failed;
        }

        private Texture2D LoadJacket(string music)
        {
            if (_songsDir == null) return Resources.Load<Texture2D>($"{JacketFolder}/{music}");
            var path = FindFile(Path.Combine(_songsDir, JacketFolder), music, JacketExtensions);
            if (path == null) return null;
            try
            {
                var texture = new Texture2D(2, 2) { name = music };
                if (ImageConversion.LoadImage(texture, File.ReadAllBytes(path))) return texture;
                Destroy(texture);
                Debug.LogWarning($"{path} は画像として読めません");
            }
            catch (System.Exception e) when (e is IOException || e is System.UnauthorizedAccessException)
            {
                Debug.LogWarning($"{path} を読めません: {e.Message}");
            }
            return null;
        }
    }
}
