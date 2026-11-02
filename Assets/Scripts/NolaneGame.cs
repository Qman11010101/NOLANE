using System.Collections.Generic;
using UnityEngine;
using UnityEngine.InputSystem;

namespace Nolane
{
    // 最小構成のプレイ画面。シーンに置かなくても起動時に自動生成される。
    // 判定調整画面は NolaneGame.Calibration.cs、曲選択のプレビューは NolaneGame.Preview.cs
    public sealed partial class NolaneGame : MonoBehaviour
    {
        // Resources の中の譜面と音声のフォルダ。譜面はすべて曲選択に並ぶ（同じ音声を指す譜面は1曲の難易度違いとしてまとめる）
        private const string ChartFolder = "Charts";
        private const string MusicFolder = "Music";
        private const string JacketFolder = "Jackets";
        private const string SongPref = "nolane.song";
        private const double LeadIn = 2.0;
        // 中断から続けるときのカウントダウン（秒）
        private const double ResumeDelay = 3.0;

        // 16:9 の基準表示領域（ワールド単位）
        private const float ViewWidth = 19.2f;
        private const float ViewHeight = 10.8f;

        // 専用キーのキー番号 0〜5 に対応するキー。1〜4 が標準、0 と 5 は特殊な用途の追加キー
        [SerializeField] private Key[] keys = { Key.S, Key.D, Key.F, Key.J, Key.K, Key.L };
        [SerializeField] private float laneLength = 9f;

        // ハイスピード: 1.0 あたり毎秒 SpeedUnit ワールド単位進む
        private const float SpeedUnit = 2f;
        private const float MinHiSpeed = 0.5f, MaxHiSpeed = 10f;
        // 判定オフセット（ミリ秒）。正の値で判定タイミングを遅らせる
        private const int MaxOffsetMs = 300;
        private const string HiSpeedPref = "nolane.hispeed";
        private const string OffsetPref = "nolane.offsetMs";
        private const string SfxPref = "nolane.sfxVolume";

        // 任意キーレーンの HOLD は持ち替えの瞬間に入力が途切れても続くよう、離してからこの秒数は押下中とみなす
        private const double AnyHoldGrace = 0.12;

        private float _hiSpeed = 4f;
        private int _offsetMs;
        private float _sfxVolume = 1f;
        private double _settingShownAt = -100;

        // キー番号 0〜5 の色（S D F J K L）
        private static readonly Color[] KeyColors =
        {
            new Color(0.38f, 0.88f, 0.80f),
            new Color(0.31f, 0.76f, 0.97f),
            new Color(0.96f, 0.56f, 0.69f),
            new Color(1.00f, 0.84f, 0.31f),
            new Color(0.65f, 0.84f, 0.65f),
            new Color(0.62f, 0.68f, 1.00f),
        };
        private static readonly Color AnyColor = new Color(1f, 0.70f, 0.0f);
        // Pノーツの枠の色。どのレーンの色とも紛れないようにする（本体はレーンの色のまま）
        private static readonly Color PNoteFrameColor = new Color(1f, 0.25f, 0.95f);
        // 難易度 Easy Normal Hard の色
        private static readonly Color[] DifficultyColors =
        {
            new Color(0.45f, 0.88f, 0.50f),
            new Color(1.00f, 0.80f, 0.30f),
            new Color(1.00f, 0.40f, 0.45f),
        };

        private enum Phase { Loading, Title, Playing, Paused, Resuming, Result, Calibrate, Error }

        private sealed class LaneView
        {
            public Transform Root;
            public SpriteRenderer Background;
            public SpriteRenderer JudgeLine;
            public SpriteRenderer KeyCap;
            public Color Color;
            public float Alpha;
            public float FlashTime = -10;
            public Color FlashColor;
            public readonly List<SpriteRenderer> BarLines = new List<SpriteRenderer>();
        }

        private sealed class NoteView
        {
            public Note Note;
            public GameObject Root;
            public SpriteRenderer Head;
            public SpriteRenderer Body;
            public readonly List<JudgePoint> Points = new List<JudgePoint>();
            public double LastPointTime;
        }

        private static NolaneGame _instance;

        private Phase _phase;
        private Chart _chart;
        private PlayJudge _judge;
        private AudioClip _clip;

        // 譜面ファイル1つ
        private sealed class ChartFile
        {
            public string Name;
            public string Text;
            public ChartInfo Info;
        }

        // 曲選択の1行。同じ音声（music）を指す譜面を難易度ごとに持つ
        private sealed class Song
        {
            public string Title;
            public string Artist;
            public string Music;
            public readonly ChartFile[] Charts = new ChartFile[ChartLevel.DifficultyCount];
            // 選ばれたときに読み込む。ジャケットのない曲は null のまま
            public Texture2D Jacket;
            public bool JacketLoaded;

            public ChartFile this[Difficulty d] => Charts[(int)d];

            // 曲の情報（曲名・アーティスト名・プレビュー）を取る譜面
            public ChartFile Main => Pick(Difficulty.Normal);

            // wanted の譜面。なければ近い難易度（同じ近さなら易しいほう）
            public ChartFile Pick(Difficulty wanted)
            {
                for (int dist = 0; dist < Charts.Length; dist++)
                {
                    int lower = (int)wanted - dist, upper = (int)wanted + dist;
                    if (lower >= 0 && Charts[lower] != null) return Charts[lower];
                    if (upper < Charts.Length && Charts[upper] != null) return Charts[upper];
                }
                return null;
            }
        }

        private readonly List<Song> _songs = new List<Song>();
        private int _songIndex;
        // 曲選択で選んでいる難易度。曲を移っても、その曲になければ近い難易度を選ぶ
        private Difficulty _difficulty = Difficulty.Normal;
        // プレイ中・直前にプレイした譜面
        private ChartFile _playing;
        // 曲選択画面に出す知らせ（音声が見つからない、譜面が読めないなど）
        private string _notice;
        // 起動時に見つけた譜面の並べ方の問題（同じ曲で難易度が重なっているなど）。曲選択にずっと出す
        private string _listWarning;
        private AudioSource _audio;
        private AudioSource _sfx;
        private AudioClip _emptyTapSound;
        private AudioClip _perfectSound;
        private AudioClip _greatSound;
        private AudioClip _goodSound;
        // 同時押しのずれで同じ音が重なると耳障りなので、この間隔（秒）より近い音は鳴らし直さない
        private const double SfxRetriggerGuard = 0.04;
        private double _lastHitSoundAt = double.NegativeInfinity;
        private double _lastSoundAt = double.NegativeInfinity;
        // このフレームの押下で取れたノーツの最も良い判定
        private Grade _pressGrade = Grade.None;
        private Camera _camera;
        // プレイ画面は 16:9 の RenderTexture に描き、外側にはそれをぼかして引き伸ばしたものを敷く。
        // 16:9 の外に置いたものはどこにも映らない
        private RenderTexture _frame;
        private RenderTexture _backdrop;
        private const int BlurDownsamples = 5, BlurUpsamples = 3;
        private Sprite _sprite;
        private Material _material;
        private Transform _world;
        private readonly List<LaneView> _lanes = new List<LaneView>();
        private readonly List<NoteView> _notes = new List<NoteView>();

        private double _startDsp;
        // 中断した曲時刻と、続きを始める dsp 時刻
        private double _pausedAt;
        private double _resumeAt;
        private double _smoothTime;
        // 表示用の曲時刻
        private double _now;
        // 判定用の曲時刻（判定オフセット適用済み）
        private double _judgeNow;
        private Grade _lastGrade;
        private double _lastDelta;
        private double _lastGradeAt = -10;
        private double _lastAnyInputAt = double.NegativeInfinity;
        private string _error;

        private GUIStyle _big, _mid, _small, _label, _diffName, _diffLevel;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        private static void ResetStatics() => _instance = null;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        private static void Boot()
        {
            if (_instance == null)
                new GameObject("NOLANE").AddComponent<NolaneGame>();
        }

        private void Awake()
        {
            _instance = this;
            _sprite = CreateWhiteSprite();
            var shader = Shader.Find("Universal Render Pipeline/2D/Sprite-Unlit-Default") ?? Shader.Find("Sprites/Default");
            _material = new Material(shader);
            _audio = gameObject.AddComponent<AudioSource>();
            _audio.playOnAwake = false;
            _audio.volume = 0.75f;
            _sfx = gameObject.AddComponent<AudioSource>();
            _sfx.playOnAwake = false;
            SetupPreview();
            _emptyTapSound = CreateNoiseSound("EmptyTap", 100f, 2000f, 180f, 0.2f);
            _perfectSound = CreateNoiseSound("HitPerfect", 2500f, 9000f, 45f, 0.5f);
            _greatSound = CreateNoiseSound("HitGreat", 1000f, 4000f, 70f, 0.45f);
            _goodSound = CreateNoiseSound("HitGood", 250f, 1200f, 100f, 0.42f);
            SetupCamera();
            _hiSpeed = Mathf.Clamp(PlayerPrefs.GetFloat(HiSpeedPref, _hiSpeed), MinHiSpeed, MaxHiSpeed);
            _offsetMs = Mathf.Clamp(PlayerPrefs.GetInt(OffsetPref, 0), -MaxOffsetMs, MaxOffsetMs);
            _sfxVolume = Mathf.Clamp01(PlayerPrefs.GetFloat(SfxPref, _sfxVolume));

            var files = new List<ChartFile>();
            foreach (var asset in Resources.LoadAll<TextAsset>(ChartFolder))
                files.Add(new ChartFile { Name = asset.name, Text = asset.text, Info = ChartLoader.ReadInfo(asset.text, asset.name) });
            if (files.Count == 0)
            {
                _error = $"Resources/{ChartFolder} に譜面がありません";
                _phase = Phase.Error;
                return;
            }
            BuildSongs(files);
            _phase = Phase.Title;
        }

        // 譜面を音声ごとに1曲へまとめ、曲名順に並べる。前回プレイした譜面を選んでおく
        private void BuildSongs(List<ChartFile> files)
        {
            files.Sort((a, b) => string.CompareOrdinal(a.Name, b.Name));
            var byMusic = new Dictionary<string, Song>();
            var duplicates = new List<string>();
            foreach (var file in files)
            {
                if (!byMusic.TryGetValue(file.Info.Music, out var song))
                {
                    song = new Song { Music = file.Info.Music };
                    byMusic.Add(file.Info.Music, song);
                    _songs.Add(song);
                }
                var d = file.Info.Difficulty;
                if (song[d] != null)
                {
                    duplicates.Add($"{file.Name}（{song[d].Name} と同じ {song.Music} の {ChartLevel.Name(d)}）");
                    continue;
                }
                song.Charts[(int)d] = file;
            }
            foreach (var song in _songs)
            {
                song.Title = song.Main.Info.Title;
                song.Artist = song.Main.Info.Artist;
            }
            _songs.Sort((a, b) => string.Compare(a.Title, b.Title, System.StringComparison.CurrentCultureIgnoreCase));
            if (duplicates.Count > 0)
                _listWarning = "曲選択に出していない譜面: " + string.Join("、", duplicates);

            string last = PlayerPrefs.GetString(SongPref, "");
            for (int i = 0; i < _songs.Count; i++)
                foreach (var chart in _songs[i].Charts)
                    if (chart != null && chart.Name == last)
                    {
                        _songIndex = i;
                        _difficulty = chart.Info.Difficulty;
                    }
        }

        private ChartFile SelectedChart => _songs[_songIndex].Pick(_difficulty);

        // 選んだ譜面の音声を読み込む。読み込みが終わると Update からプレイを始める
        private void LoadSong(ChartFile chart)
        {
            _notice = null;
            StopPreview();
            if (!AcquireClip(chart.Info.Music))
            {
                _notice = $"Resources/{MusicFolder}/{chart.Info.Music} の音声が見つかりません";
                return;
            }
            _playing = chart;
            PlayerPrefs.SetString(SongPref, chart.Name);
            PlayerPrefs.Save();
            _phase = Phase.Loading;
        }

        // 曲の音声を _clip に読み込み始める（前の曲の音声は解放する）。見つからなければ false
        private bool AcquireClip(string music)
        {
            var clip = Resources.Load<AudioClip>($"{MusicFolder}/{music}");
            if (clip == null) return false;
            if (_clip != null && _clip != clip) Resources.UnloadAsset(_clip);
            _clip = clip;
            if (_clip.loadState == AudioDataLoadState.Unloaded)
                _clip.LoadAudioData();
            return true;
        }

        private Texture2D JacketOf(Song song)
        {
            if (!song.JacketLoaded)
            {
                song.JacketLoaded = true;
                song.Jacket = Resources.Load<Texture2D>($"{JacketFolder}/{song.Music}");
            }
            return song.Jacket;
        }

        private void MoveSong(int delta)
        {
            _songIndex = Mathf.Clamp(_songIndex + delta, 0, _songs.Count - 1);
            _notice = null;
        }

        // 今の曲にある難易度の中で、選んでいる難易度から delta 方向の次へ移る
        private void MoveDifficulty(int delta)
        {
            var song = _songs[_songIndex];
            for (int d = (int)SelectedChart.Info.Difficulty + delta; d >= 0 && d < ChartLevel.DifficultyCount; d += delta)
            {
                if (song.Charts[d] == null) continue;
                _difficulty = (Difficulty)d;
                _notice = null;
                return;
            }
        }

        private void SetupCamera()
        {
            _camera = Camera.main;
            if (_camera == null)
            {
                var go = new GameObject("Main Camera") { tag = "MainCamera" };
                _camera = go.AddComponent<Camera>();
                go.transform.position = new Vector3(0, 0, -10);
            }
            _camera.orthographic = true;
            _camera.orthographicSize = ViewHeight / 2;
            _camera.clearFlags = CameraClearFlags.SolidColor;
            _camera.backgroundColor = new Color(0.04f, 0.04f, 0.08f);

            // 画面へは OnGUI で 16:9 の描画結果を貼るだけなので、画面側のカメラは黒く消すだけ
            var screen = new GameObject("Screen Camera").AddComponent<Camera>();
            screen.transform.SetParent(transform, false);
            screen.cullingMask = 0;
            screen.clearFlags = CameraClearFlags.SolidColor;
            screen.backgroundColor = Color.black;
            screen.depth = _camera.depth + 1;
        }

        // 画面の中の 16:9 領域（ピクセル）
        private static Rect FrameRect()
        {
            float aspect = (float)Screen.width / Mathf.Max(1, Screen.height);
            float w, h;
            if (aspect >= 16f / 9f) { h = Screen.height; w = Mathf.Round(h * 16f / 9f); }
            else { w = Screen.width; h = Mathf.Round(w * 9f / 16f); }
            return new Rect(Mathf.Floor((Screen.width - w) / 2), Mathf.Floor((Screen.height - h) / 2), Mathf.Max(16, w), Mathf.Max(9, h));
        }

        // 画面サイズに合わせて 16:9 の描画先を作り直す
        private void EnsureFrame()
        {
            var r = FrameRect();
            int w = (int)r.width, h = (int)r.height;
            if (_frame != null && _frame.width == w && _frame.height == h) return;
            var oldFrame = _frame;
            _frame = new RenderTexture(w, h, 16) { name = "Frame", filterMode = FilterMode.Bilinear };
            _camera.targetTexture = _frame;
            if (oldFrame != null) Destroy(oldFrame);
            if (_backdrop != null) Destroy(_backdrop);
            int scale = 1 << (BlurDownsamples - BlurUpsamples);
            _backdrop = new RenderTexture(Mathf.Max(1, w / scale), Mathf.Max(1, h / scale), 0) { name = "Backdrop", filterMode = FilterMode.Bilinear };
        }

        // 縮小を重ねてから段階的に拡大し、シェーダーを使わずにぼかす
        private void UpdateBackdrop()
        {
            var active = RenderTexture.active;
            var src = _frame;
            int w = _frame.width, h = _frame.height;
            for (int i = 0; i < BlurDownsamples + BlurUpsamples; i++)
            {
                bool last = i == BlurDownsamples + BlurUpsamples - 1;
                if (i < BlurDownsamples) { w = Mathf.Max(1, w / 2); h = Mathf.Max(1, h / 2); }
                else { w *= 2; h *= 2; }
                var dst = last ? _backdrop : RenderTexture.GetTemporary(w, h, 0);
                dst.filterMode = FilterMode.Bilinear;
                Graphics.Blit(src, dst);
                if (src != _frame) RenderTexture.ReleaseTemporary(src);
                src = dst;
            }
            RenderTexture.active = active;
        }

        private void OnDestroy()
        {
            if (_camera != null) _camera.targetTexture = null;
            if (_frame != null) Destroy(_frame);
            if (_backdrop != null) Destroy(_backdrop);
        }

        private static Sprite CreateWhiteSprite()
        {
            var tex = new Texture2D(4, 4) { filterMode = FilterMode.Point };
            var pixels = new Color[16];
            for (int i = 0; i < pixels.Length; i++) pixels[i] = Color.white;
            tex.SetPixels(pixels);
            tex.Apply();
            return Sprite.Create(tex, new Rect(0, 0, 4, 4), new Vector2(0.5f, 0.5f), 4);
        }

        private SpriteRenderer Quad(Transform parent, string name, Color color, int order)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            var sr = go.AddComponent<SpriteRenderer>();
            sr.sprite = _sprite;
            sr.sharedMaterial = _material;
            sr.color = color;
            sr.sortingOrder = order;
            return sr;
        }

        private static void Place(SpriteRenderer sr, float y0, float y1, float width)
        {
            sr.transform.localPosition = new Vector3(0, (y0 + y1) * 0.5f, 0);
            sr.transform.localScale = new Vector3(width, Mathf.Max(0.001f, y1 - y0), 1);
        }

        private void StartPlay()
        {
            if (_world != null)
                Destroy(_world.gameObject);
            _lanes.Clear();
            _notes.Clear();

            try
            {
                _chart = ChartLoader.Load(_playing.Text, _clip.length, _playing.Name);
            }
            catch (System.FormatException e)
            {
                // 譜面の誤りは曲選択に戻って知らせる（ほかの曲は遊べるように）
                ShowTitle();
                _notice = $"{_playing.Name}: {e.Message}";
                return;
            }
            _scrollNow = new double[_chart.Lanes.Count];
            _judge = new PlayJudge(_chart);
            _judge.Judged += OnJudged;
            _lastGradeAt = -10;

            _world = new GameObject("World").transform;

            for (int i = 0; i < _chart.Lanes.Count; i++)
            {
                var def = _chart.Lanes[i];
                var root = new GameObject($"Lane {i}").transform;
                root.SetParent(_world, false);
                var color = def.Key == LaneDef.AnyKey ? AnyColor : KeyColors[def.Key % KeyColors.Length];
                var lane = new LaneView
                {
                    Root = root,
                    Color = color,
                    Background = Quad(root, "Background", color, 0),
                    JudgeLine = Quad(root, "JudgeLine", Color.white, 1),
                    KeyCap = Quad(root, "KeyCap", color, 1),
                };
                Place(lane.Background, 0, laneLength, def.Width);
                Place(lane.JudgeLine, -0.04f, 0.04f, def.Width);
                Place(lane.KeyCap, -0.75f, -0.15f, def.Width * 0.9f);
                for (int b = 0; b < BarLinesPerLane; b++)
                {
                    var barLine = Quad(root, "BarLine", Color.white, 1);
                    barLine.enabled = false;
                    lane.BarLines.Add(barLine);
                }
                _lanes.Add(lane);
            }

            var viewsByNote = new Dictionary<Note, NoteView>();
            foreach (var note in _chart.Notes)
            {
                var lane = _lanes[note.Lane];
                float width = _chart.Lanes[note.Lane].Width;
                var view = new NoteView { Note = note, Root = new GameObject("Note") };
                view.Root.transform.SetParent(lane.Root, false);
                var noteColor = lane.Color;
                view.Head = Quad(view.Root.transform, "Head", Color.Lerp(noteColor, Color.white, 0.25f), 3);
                view.Head.transform.localScale = new Vector3(width * 0.92f, note.Combo >= 25 ? 0.42f : 0.26f, 1);
                if (note.Kind == NoteKind.PNote)
                {
                    // Head の子なので、Head より一回り大きい分が枠として見える
                    var frame = Quad(view.Head.transform, "Frame", PNoteFrameColor, 2);
                    frame.transform.localScale = new Vector3(1.08f, 1.6f, 1);
                }
                if (note.Kind == NoteKind.Hold)
                {
                    var bodyColor = noteColor;
                    bodyColor.a = 0.55f;
                    view.Body = Quad(view.Root.transform, "Body", bodyColor, 2);
                }
                view.Root.SetActive(false);
                _notes.Add(view);
                viewsByNote[note] = view;
            }
            foreach (var p in _judge.Points)
            {
                var view = viewsByNote[p.Note];
                view.Points.Add(p);
                view.LastPointTime = System.Math.Max(view.LastPointTime, p.Time);
            }

            _audio.Stop();
            _audio.clip = _clip;
            _audio.timeSamples = 0;
            _startDsp = AudioSettings.dspTime + LeadIn;
            _audio.PlayScheduled(_startDsp);
            _smoothTime = -LeadIn;
            _lastAnyInputAt = double.NegativeInfinity;
            _phase = Phase.Playing;
        }

        private void OnJudged(JudgePoint p)
        {
            var lane = _lanes[p.Lane];
            lane.FlashTime = (float)_now;
            lane.FlashColor = GradeColor(p.Result);
            // HOLD の途中判定点は表示が埋もれるので中央表示は押下判定と MISS のみ
            if (p.Kind != PointKind.Held || p.Result == Grade.Miss)
            {
                _lastGrade = p.Result;
                _lastDelta = p.Delta;
                _lastGradeAt = _now;
            }
            // 判定音は押下で取れたノーツにだけ鳴らす（HOLD の途中判定点と MISS は無音）
            if (p.Kind == PointKind.Press && p.Result != Grade.Miss &&
                (_pressGrade == Grade.None || p.Result < _pressGrade))
                _pressGrade = p.Result;
        }

        private void Update()
        {
            EnsureFrame();

            var kb = Keyboard.current;
            if (kb != null && _phase != Phase.Loading && _phase != Phase.Error)
                HandleSettingKeys(kb, _phase != Phase.Title);
            switch (_phase)
            {
                case Phase.Loading:
                    if (_clip.loadState == AudioDataLoadState.Loaded) StartPlay();
                    else if (_clip.loadState == AudioDataLoadState.Failed)
                    {
                        _notice = $"{_playing.Info.Music} の音声を読み込めませんでした";
                        _phase = Phase.Title;
                    }
                    return;
                case Phase.Title:
                    if (kb != null)
                    {
                        if (kb.upArrowKey.wasPressedThisFrame) MoveSong(-1);
                        else if (kb.downArrowKey.wasPressedThisFrame) MoveSong(1);
                        else if (kb.pageUpKey.wasPressedThisFrame) MoveSong(-SongRows);
                        else if (kb.pageDownKey.wasPressedThisFrame) MoveSong(SongRows);
                        else if (kb.leftArrowKey.wasPressedThisFrame) MoveDifficulty(-1);
                        else if (kb.rightArrowKey.wasPressedThisFrame) MoveDifficulty(1);
                        else if (kb.enterKey.wasPressedThisFrame || kb.spaceKey.wasPressedThisFrame) LoadSong(SelectedChart);
                        else if (kb.cKey.wasPressedThisFrame) StartCalibration();
                    }
                    if (_phase == Phase.Title) UpdatePreview();
                    return;
                case Phase.Paused:
                    // ハイスピードを変えたら止まっている画面にも映す
                    UpdateNotes();
                    if (kb == null) return;
                    if (kb.enterKey.wasPressedThisFrame || kb.spaceKey.wasPressedThisFrame) ResumePlay();
                    else if (kb.rKey.wasPressedThisFrame) StartPlay();
                    else if (kb.escapeKey.wasPressedThisFrame) ShowTitle();
                    return;
                case Phase.Resuming:
                    UpdateNotes();
                    if (kb != null && kb.escapeKey.wasPressedThisFrame) PausePlay();
                    else if (AudioSettings.dspTime >= _resumeAt) _phase = Phase.Playing;
                    return;
                case Phase.Result:
                    if (kb == null) return;
                    if (kb.rKey.wasPressedThisFrame || kb.enterKey.wasPressedThisFrame) StartPlay();
                    else if (kb.cKey.wasPressedThisFrame) StartCalibration();
                    else if (kb.escapeKey.wasPressedThisFrame) ShowTitle();
                    return;
                case Phase.Calibrate:
                    UpdateCalibration(kb);
                    return;
                case Phase.Error:
                    return;
            }

            if (kb != null && kb.escapeKey.wasPressedThisFrame)
            {
                PausePlay();
                return;
            }

            UpdateClock();
            PollPresses(kb, _judgeNow, out var keyHits, out bool otherHit);
            foreach (int k in keyHits)
                _judge.Press(k, _judgeNow);
            if (otherHit)
                _judge.Press(-2, _judgeNow);
            PlayInputSound(keyHits.Count > 0 || otherHit);
            _judge.Update(_judgeNow, IsLaneHeld);

            UpdateLanes();
            UpdateNotes();

            // 通常プレイは成績にかかわらず曲の最後まで継続する
            if (_now > _clip.length + 0.5 && _judge.AllResolved)
            {
                _phase = Phase.Result;
                _audio.Stop();
            }
        }

        // 曲を止めて、今の曲時刻を覚えておく。カウントダウン中なら覚えている時刻のまま
        private void PausePlay()
        {
            if (_phase == Phase.Playing) _pausedAt = AudioSettings.dspTime - _startDsp;
            _audio.Stop();
            _phase = Phase.Paused;
        }

        // カウントダウンのあと、止めた時刻から続ける
        private void ResumePlay()
        {
            _resumeAt = AudioSettings.dspTime + ResumeDelay;
            _startDsp = _resumeAt - _pausedAt;
            _smoothTime = _pausedAt;
            // 曲が終わったあとの余白で止めていたら音声はもうない
            if (_pausedAt < _clip.length)
            {
                _audio.timeSamples = _pausedAt > 0 ? (int)(_pausedAt * _clip.frequency) : 0;
                _audio.PlayScheduled(System.Math.Max(_resumeAt, _startDsp));
            }
            _phase = Phase.Resuming;
        }

        private void ShowTitle()
        {
            _audio.Stop();
            if (_world != null)
                Destroy(_world.gameObject);
            _world = null;
            _lanes.Clear();
            _notes.Clear();
            _phase = Phase.Title;
        }

        private readonly List<int> _keyHits = new List<int>();

        // このフレームの新規押下を集める。任意キーレーンの HOLD 用に最後の入力時刻も記録する
        private void PollPresses(Keyboard kb, double now, out List<int> keyHits, out bool otherHit)
        {
            _keyHits.Clear();
            keyHits = _keyHits;
            otherHit = false;
            if (kb != null)
            {
                for (int k = 0; k < keys.Length; k++)
                    if (kb[keys[k]].wasPressedThisFrame)
                        _keyHits.Add(k);
                foreach (var key in kb.allKeys)
                    if (key != null && key.wasPressedThisFrame && !IsGameKey(key.keyCode) && !IsSystemKey(key.keyCode))
                        otherHit = true;
            }
            // マウスのボタンとタッチは任意キーレーンだけに反応する入力として扱う
            foreach (var button in PointerButtons())
                if (button.wasPressedThisFrame)
                    otherHit = true;

            if (_keyHits.Count > 0 || otherHit || (kb != null && IsAnyInputHeld(kb)))
                _lastAnyInputAt = now;
        }

        // このフレームの入力の音を1つだけ鳴らす。ノーツを取れていれば判定音、取れていなければ空打ち音
        private void PlayInputSound(bool pressed)
        {
            double t = Time.unscaledTimeAsDouble;
            if (_pressGrade != Grade.None)
            {
                if (t - _lastHitSoundAt >= SfxRetriggerGuard)
                {
                    _sfx.PlayOneShot(HitSoundOf(_pressGrade), _sfxVolume);
                    _lastHitSoundAt = t;
                    _lastSoundAt = t;
                }
            }
            else if (pressed && t - _lastSoundAt >= SfxRetriggerGuard)
            {
                _sfx.PlayOneShot(_emptyTapSound, _sfxVolume);
                _lastSoundAt = t;
            }
            _pressGrade = Grade.None;
        }

        private AudioClip HitSoundOf(Grade grade)
        {
            switch (grade)
            {
                case Grade.PerfectPlus:
                case Grade.Perfect: return _perfectSound;
                case Grade.Great: return _greatSound;
                default: return _goodSound;
            }
        }

        // dspTime は音声バッファ単位でしか進まないので、フレーム時間で補間しつつ追従させる
        private void UpdateClock()
        {
            double target = AudioSettings.dspTime - _startDsp;
            _smoothTime += Time.unscaledDeltaTime;
            double drift = target - _smoothTime;
            if (System.Math.Abs(drift) > 0.05) _smoothTime = target;
            else _smoothTime += drift * 0.1;
            _now = _smoothTime;
            _judgeNow = _smoothTime - _offsetMs / 1000.0;
        }

        // ↑↓: ハイスピード ±0.1（Shift で ±1.0）、←→: 判定オフセット ±5ms（Shift で ±1ms）、[ ]: 打鍵音の音量
        // 曲選択では ↑↓ を曲、←→ を難易度の選択に使うので、ハイスピードと判定オフセットは変えない
        private void HandleSettingKeys(Keyboard kb, bool arrowKeys)
        {
            bool fine = kb.shiftKey.isPressed;
            float speedStep = fine ? 1f : 0.1f;
            int offsetStep = fine ? 1 : 5;
            bool changed = false;

            if (arrowKeys && kb.upArrowKey.wasPressedThisFrame) { _hiSpeed += speedStep; changed = true; }
            if (arrowKeys && kb.downArrowKey.wasPressedThisFrame) { _hiSpeed -= speedStep; changed = true; }
            if (arrowKeys && kb.rightArrowKey.wasPressedThisFrame) { _offsetMs += offsetStep; changed = true; }
            if (arrowKeys && kb.leftArrowKey.wasPressedThisFrame) { _offsetMs -= offsetStep; changed = true; }
            if (kb.rightBracketKey.wasPressedThisFrame) { _sfxVolume += 0.1f; changed = true; }
            if (kb.leftBracketKey.wasPressedThisFrame) { _sfxVolume -= 0.1f; changed = true; }
            if (!changed) return;

            _hiSpeed = Mathf.Clamp(Mathf.Round(_hiSpeed * 10f) / 10f, MinHiSpeed, MaxHiSpeed);
            _offsetMs = Mathf.Clamp(_offsetMs, -MaxOffsetMs, MaxOffsetMs);
            _sfxVolume = Mathf.Clamp01(Mathf.Round(_sfxVolume * 10f) / 10f);
            PlayerPrefs.SetFloat(SfxPref, _sfxVolume);
            PlayerPrefs.SetFloat(HiSpeedPref, _hiSpeed);
            PlayerPrefs.SetInt(OffsetPref, _offsetMs);
            PlayerPrefs.Save();
            _settingShownAt = Time.unscaledTimeAsDouble;
        }

        // 設定・操作用のキーは任意キーレーンの入力として扱わない
        private static bool IsSystemKey(Key key)
        {
            switch (key)
            {
                case Key.Escape:
                case Key.UpArrow:
                case Key.DownArrow:
                case Key.LeftArrow:
                case Key.RightArrow:
                case Key.LeftShift:
                case Key.RightShift:
                case Key.LeftBracket:
                case Key.RightBracket:
                    return true;
                default:
                    return false;
            }
        }

        private bool IsGameKey(Key key)
        {
            foreach (var k in keys)
                if (k == key) return true;
            return false;
        }

        private bool IsLaneHeld(int lane)
        {
            var kb = Keyboard.current;
            if (kb == null) return false;
            int key = _chart.Lanes[lane].Key;
            if (key != LaneDef.AnyKey) return kb[keys[key]].isPressed;
            // 任意キーレーンはどの入力でもよく、持ち替えの瞬間の途切れも猶予する
            return _judgeNow - _lastAnyInputAt <= AnyHoldGrace;
        }

        // 任意キーレーン用: 設定用以外のキー（専用キーを含む）かマウス・タッチが押されているか
        private bool IsAnyInputHeld(Keyboard kb)
        {
            foreach (var k in kb.allKeys)
                if (k != null && k.isPressed && !IsSystemKey(k.keyCode))
                    return true;
            foreach (var button in PointerButtons())
                if (button.isPressed)
                    return true;
            return false;
        }

        private static IEnumerable<UnityEngine.InputSystem.Controls.ButtonControl> PointerButtons()
        {
            var mouse = Mouse.current;
            if (mouse != null)
            {
                yield return mouse.leftButton;
                yield return mouse.rightButton;
                yield return mouse.middleButton;
                yield return mouse.backButton;
                yield return mouse.forwardButton;
            }
            var touch = Touchscreen.current;
            if (touch != null)
                yield return touch.primaryTouch.press;
        }

        // 判定音と空打ち音を生成する。音階に聞こえないよう、音程のないノイズの帯域と減衰の速さだけで音色を分ける。
        // 帯域は lowHz〜highHz、良い判定ほど明るく長い。重なっても割れにくいよう歪ませず、音量に余裕を残す
        private static AudioClip CreateNoiseSound(string name, float lowHz, float highHz, float decay, float peak)
        {
            int rate = AudioSettings.outputSampleRate;
            // 減衰が -60dB になるまでの長さ
            var data = new float[(int)(rate * 6.9f / decay)];
            var rng = new System.Random(1);
            float lowCoef = 1 - Mathf.Exp(-2 * Mathf.PI * lowHz / rate);
            float highCoef = 1 - Mathf.Exp(-2 * Mathf.PI * highHz / rate);
            float low = 0, high = 0, max = 0;
            for (int i = 0; i < data.Length; i++)
            {
                float t = (float)i / rate;
                float white = (float)(rng.NextDouble() * 2 - 1);
                low += lowCoef * (white - low);
                high += highCoef * (white - high);
                data[i] = (high - low) * Mathf.Exp(-t * decay);
                max = Mathf.Max(max, Mathf.Abs(data[i]));
            }
            // 最大音量を peak に揃え、末尾でプツッと鳴らないようフェードアウトする
            int fade = rate * 5 / 1000;
            for (int i = 0; i < data.Length; i++)
                data[i] *= peak / max * Mathf.Clamp01((float)(data.Length - 1 - i) / fade);
            var clip = AudioClip.Create(name, data.Length, 1, rate, false);
            clip.SetData(data, 0);
            return clip;
        }

        // メトロノームのクリック音を生成する
        private static AudioClip CreateTick(string name, float frequency, float noise)
        {
            int rate = AudioSettings.outputSampleRate;
            int length = rate * 70 / 1000;
            var data = new float[length];
            var rng = new System.Random(1);
            for (int i = 0; i < length; i++)
            {
                float t = (float)i / rate;
                float env = Mathf.Exp(-t * 60f);
                float tone = Mathf.Sin(2 * Mathf.PI * frequency * t) + 0.5f * Mathf.Sin(Mathf.PI * frequency * t);
                float hiss = (float)(rng.NextDouble() * 2 - 1) * Mathf.Exp(-t * 300f);
                // 曲に埋もれないよう軽く歪ませて音圧を上げる
                data[i] = (float)System.Math.Tanh(2.2f * (tone * (1 - noise) + hiss * noise) * env);
            }
            var clip = AudioClip.Create(name, length, 1, rate, false);
            clip.SetData(data, 0);
            return clip;
        }

        private void UpdateLanes()
        {
            // レーンごとに流れる速さが違うので、今の位置もレーンごとに求める（ノーツはレーンを隠していても動く）
            for (int i = 0; i < _lanes.Count; i++)
                _scrollNow[i] = _chart.Scroll(i, _now);

            for (int i = 0; i < _lanes.Count; i++)
            {
                var lane = _lanes[i];
                var state = _chart.LaneMotion(i, _now);
                lane.Root.localPosition = state.Position;
                lane.Root.localRotation = Quaternion.Euler(0, 0, state.Rotation);
                lane.Root.localScale = new Vector3(state.Scale, state.Scale * state.ScaleY, 1);
                lane.Alpha = state.Alpha;

                bool held = IsLaneHeld(i);
                float flash = Mathf.Clamp01(1 - (float)(_now - lane.FlashTime) / 0.15f);

                var bg = Color.Lerp(lane.Color * 0.25f, lane.Color * 0.5f, held ? 1 : 0);
                bg.a = 0.45f * state.Alpha;
                lane.Background.color = bg;

                var line = Color.Lerp(Color.white, lane.FlashColor, flash);
                line.a = state.Alpha;
                lane.JudgeLine.color = line;
                lane.JudgeLine.transform.localScale = new Vector3(_chart.Lanes[i].Width, 0.08f + flash * 0.12f, 1);

                var cap = held ? Color.white : lane.Color * 0.8f;
                cap.a = state.Alpha;
                lane.KeyCap.color = cap;

                if (state.Alpha > 0.01f) UpdateBarLines(i);
                for (int b = 0; b < lane.BarLines.Count; b++)
                {
                    var barLine = lane.BarLines[b];
                    bool show = b < _barLineY.Count && state.Alpha > 0.01f;
                    barLine.enabled = show;
                    if (!show) continue;
                    Place(barLine, _barLineY[b] - 0.015f, _barLineY[b] + 0.015f, _chart.Lanes[i].Width);
                    barLine.color = new Color(1, 1, 1, 0.35f * state.Alpha);
                }
            }
        }

        private const int BarLinesPerLane = 12;
        private readonly List<float> _barLineY = new List<float>();

        // 停止や逆走で前後の小節線がレーンに戻ってくることもあるので、少し前から先まで見る
        private const int BarLookBehind = 8, BarLookAhead = 64;

        // レーン lane の小節線の位置（レーン上の距離）
        private void UpdateBarLines(int lane)
        {
            _barLineY.Clear();
            double barSec = 4 * 60.0 / _chart.Bpm;
            int first = (int)System.Math.Floor((_now - _chart.Offset) / barSec);
            for (int k = System.Math.Max(0, first - BarLookBehind); k < first + BarLookAhead && _barLineY.Count < BarLinesPerLane; k++)
            {
                float y = Y(lane, _chart.Offset + k * barSec);
                if (y >= 0 && y <= laneLength) _barLineY.Add(y);
            }
        }

        private double[] _scrollNow = new double[0];

        private float Y(int lane, double time) => (float)(_chart.Scroll(lane, time) - _scrollNow[lane]) * _hiSpeed * SpeedUnit;

        private void UpdateNotes()
        {
            foreach (var view in _notes)
            {
                var note = view.Note;
                float width = _chart.Lanes[note.Lane].Width;
                float y0 = Y(note.Lane, note.Time);
                float y1 = note.Kind != NoteKind.Hold ? y0 : Y(note.Lane, note.EndTime);

                // HOLD は終点に判定がないので、帯は終点まで描く
                bool done = note.Kind != NoteKind.Hold || _now > note.EndTime;
                foreach (var p in view.Points)
                    if (p.Result == Grade.None) { done = false; break; }

                bool visible = !done && y0 < laneLength && y1 > -1.5f;
                if (view.Root.activeSelf != visible) view.Root.SetActive(visible);
                if (!visible) continue;

                switch (note.Kind)
                {
                    case NoteKind.Tap:
                    case NoteKind.PNote:
                        view.Head.transform.localPosition = new Vector3(0, y0, 0);
                        break;
                    case NoteKind.Hold:
                    {
                        bool headPending = view.Points[0].Result == Grade.None;
                        view.Head.enabled = headPending;
                        view.Head.transform.localPosition = new Vector3(0, y0, 0);
                        float from = _now >= note.Time ? 0 : y0;
                        Place(view.Body, from, Mathf.Min(y1, laneLength), width * 0.7f);
                        var c = view.Body.color;
                        // 最後の判定点を過ぎたら薄くして、離してよいことを示す
                        if (_judgeNow > view.LastPointTime) c.a = 0.18f;
                        else c.a = IsLaneHeld(note.Lane) && _now >= note.Time ? 0.85f : 0.45f;
                        view.Body.color = c;
                        break;
                    }
                }
            }
        }

        private static Color GradeColor(Grade g)
        {
            switch (g)
            {
                case Grade.PerfectPlus: return new Color(1f, 0.95f, 0.55f);
                case Grade.Perfect: return new Color(1f, 0.85f, 0.3f);
                case Grade.Great: return new Color(0.4f, 0.9f, 1f);
                case Grade.Good: return new Color(0.5f, 1f, 0.5f);
                case Grade.Miss: return new Color(1f, 0.3f, 0.3f);
                default: return Color.white;
            }
        }

        private static string GradeName(Grade g)
        {
            switch (g)
            {
                case Grade.PerfectPlus: return "PERFECT+";
                case Grade.Perfect: return "PERFECT";
                case Grade.Great: return "GREAT";
                case Grade.Good: return "GOOD";
                case Grade.Miss: return "MISS";
                default: return "";
            }
        }

        private void EnsureStyles()
        {
            if (_big != null) return;
            _big = new GUIStyle(GUI.skin.label) { fontSize = 72, fontStyle = FontStyle.Bold, alignment = TextAnchor.MiddleCenter };
            _mid = new GUIStyle(GUI.skin.label) { fontSize = 40, fontStyle = FontStyle.Bold, alignment = TextAnchor.MiddleCenter };
            _small = new GUIStyle(GUI.skin.label) { fontSize = 26, alignment = TextAnchor.UpperLeft };
            _label = new GUIStyle(GUI.skin.label) { fontSize = 22, fontStyle = FontStyle.Bold, alignment = TextAnchor.MiddleCenter };
            _diffName = new GUIStyle(GUI.skin.label) { fontSize = 16, fontStyle = FontStyle.Bold, alignment = TextAnchor.UpperCenter };
            _diffLevel = new GUIStyle(GUI.skin.label) { fontSize = 30, fontStyle = FontStyle.Bold, alignment = TextAnchor.LowerCenter };
        }

        // 「HARD Lv 10.9」
        private static string DifficultyText(ChartInfo info) => $"{ChartLevel.Name(info.Difficulty)}  Lv {ChartLevel.Format(info.Level)}";

        // 「曲名 / アーティスト名」
        private static string TitleText(ChartInfo info) => info.Artist == null ? info.Title : $"{info.Title} / {info.Artist}";

        private void OnGUI()
        {
            EnsureStyles();

            var frame = FrameRect();
            float s = frame.height / 1080f;

            if (Event.current.type == EventType.Repaint && _frame != null)
            {
                // 外側: 16:9 の絵をぼかして画面全体を覆うまで引き伸ばし、暗くする
                UpdateBackdrop();
                float cover = Mathf.Max(Screen.width / frame.width, Screen.height / frame.height);
                float cw = frame.width * cover, ch = frame.height * cover;
                GUI.color = Color.white;
                GUI.DrawTexture(new Rect((Screen.width - cw) / 2, (Screen.height - ch) / 2, cw, ch), _backdrop, ScaleMode.StretchToFill, false);
                GUI.color = new Color(0, 0, 0, 0.6f);
                GUI.DrawTexture(new Rect(0, 0, Screen.width, Screen.height), Texture2D.whiteTexture);
                GUI.color = Color.white;
                GUI.DrawTexture(frame, _frame, ScaleMode.StretchToFill, false);
            }

            if (_phase == Phase.Playing || _phase == Phase.Paused || _phase == Phase.Resuming || _phase == Phase.Result)
            {
                // レーンやノーツに添える文字も 16:9 の外にはみ出さないよう切り取る
                GUI.BeginClip(frame);
                DrawWorldLabels(s);
                GUI.EndClip();
            }

            // 16:9 領域を 1920x1080 の仮想座標として描く
            GUI.matrix = Matrix4x4.TRS(new Vector3(frame.x, frame.y, 0), Quaternion.identity, new Vector3(s, s, 1));

            switch (_phase)
            {
                case Phase.Error:
                    GUI.color = Color.red;
                    GUI.Label(new Rect(0, 480, 1920, 120), _error, _mid);
                    return;
                case Phase.Loading:
                    GUI.Label(new Rect(0, 480, 1920, 120), "LOADING...", _mid);
                    return;
                case Phase.Title:
                    DrawTitle();
                    break;
                case Phase.Calibrate:
                    DrawCalibration();
                    break;
                case Phase.Playing:
                    DrawHud();
                    break;
                case Phase.Paused:
                    DrawHud();
                    DrawPause();
                    break;
                case Phase.Resuming:
                    DrawHud();
                    GUI.Label(new Rect(0, 400, 1920, 260), System.Math.Ceiling(_resumeAt - AudioSettings.dspTime).ToString("0"), _big);
                    break;
                case Phase.Result:
                    DrawResult();
                    break;
            }
            GUI.matrix = Matrix4x4.identity;
        }

        private void DrawWorldLabels(float scale)
        {
            int fontSize = Mathf.RoundToInt(22 * scale);
            _label.fontSize = Mathf.Max(8, fontSize);

            for (int i = 0; i < _lanes.Count; i++)
            {
                var lane = _lanes[i];
                if (lane.Alpha < 0.05f) continue;
                int key = _chart.Lanes[i].Key;
                string text = key == LaneDef.AnyKey ? "ANY" : keys[key].ToString();
                var p = _camera.WorldToScreenPoint(lane.Root.TransformPoint(0, -0.45f, 0));
                GUI.color = new Color(0, 0, 0, lane.Alpha);
                GUI.Label(new Rect(p.x - 50, _camera.pixelHeight - p.y - 20, 100, 40), text, _label);
            }

            // コンボ増加量の大きいノーツには増加量を添える
            GUI.color = Color.black;
            foreach (var view in _notes)
            {
                if (!view.Root.activeSelf || view.Note.Combo < 10 || view.Head == null || !view.Head.enabled) continue;
                var p = _camera.WorldToScreenPoint(view.Head.transform.position);
                GUI.Label(new Rect(p.x - 80, _camera.pixelHeight - p.y - 20, 160, 40), $"x{view.Note.Combo}", _label);
            }
            GUI.color = Color.white;
        }

        private void DrawHud()
        {
            GUI.color = Color.white;
            GUI.Label(new Rect(40, 24, 1200, 40), $"NOLANE  -  {TitleText(_playing.Info)}  (BPM {_chart.Bpm:0.##})", _small);
            GUI.color = DifficultyColors[(int)_playing.Info.Difficulty];
            GUI.Label(new Rect(40, 96, 800, 40), DifficultyText(_playing.Info), _small);
            GUI.color = Color.white;
            GUI.Label(new Rect(40, 60, 800, 40), $"{System.Math.Max(0, _now):0.0} / {_clip.length:0.0} s", _small);

            var right = new GUIStyle(_mid) { alignment = TextAnchor.UpperRight };
            GUI.Label(new Rect(1120, 20, 760, 60), $"{System.Math.Min(100, _judge.Score):0.00}%", right);

            if (_judge.Combo > 0)
            {
                GUI.Label(new Rect(0, 140, 1920, 100), _judge.Combo.ToString(), _big);
                GUI.Label(new Rect(0, 220, 1920, 50), "COMBO", _small.Center());
            }

            float age = (float)(_now - _lastGradeAt);
            if (age < 0.5f)
            {
                var c = GradeColor(_lastGrade);
                c.a = 1 - age / 0.5f;
                GUI.color = c;
                string timing = _lastGrade == Grade.Miss || _lastGrade == Grade.PerfectPlus || _lastDelta == 0
                    ? "" : _lastDelta < 0 ? "  FAST" : "  SLOW";
                GUI.Label(new Rect(0, 290, 1920, 60), GradeName(_lastGrade) + timing, _mid);
                GUI.color = Color.white;
            }

            if (_now < 0 && _phase == Phase.Playing)
                GUI.Label(new Rect(0, 400, 1920, 260),
                    $"READY\n専用キー: {UsedKeyNames()}   任意キーレーン(ANY): どのキーでもマウスでも\n" +
                    "↑↓: ハイスピード   ←→: 判定オフセット   [ ]: 打鍵音   Esc: 中断", _mid);

            DrawCounts(new Rect(40, 860, 600, 200));
            DrawSettings();
        }

        // この譜面で使う専用キー
        private string UsedKeyNames()
        {
            var used = new SortedSet<int>();
            foreach (var lane in _chart.Lanes)
                if (lane.Key != LaneDef.AnyKey) used.Add(lane.Key);
            var names = new List<string>();
            foreach (int k in used) names.Add(keys[k].ToString());
            return names.Count > 0 ? string.Join(" ", names) : "なし";
        }

        private void DrawPause()
        {
            GUI.color = new Color(0, 0, 0, 0.75f);
            GUI.DrawTexture(new Rect(460, 340, 1000, 340), Texture2D.whiteTexture);
            GUI.color = Color.white;
            GUI.Label(new Rect(460, 370, 1000, 110), "PAUSE", _big);
            GUI.Label(new Rect(460, 510, 1000, 120), "Enter / Space: 続ける\nR: やり直し   Esc: 曲選択に戻る", _small.Center());
        }

        private void DrawSettings()
        {
            bool recent = Time.unscaledTimeAsDouble - _settingShownAt < 1.5;
            var style = new GUIStyle(_small) { alignment = TextAnchor.LowerRight, fontSize = recent ? 34 : 26 };
            GUI.color = recent ? new Color(1f, 0.9f, 0.4f) : Color.white;
            GUI.Label(new Rect(1080, 900, 800, 140), $"HI-SPEED {_hiSpeed:0.0}\nOFFSET {_offsetMs:+0;-0;0} ms\nSE {_sfxVolume * 100:0}%", style);
            GUI.color = Color.white;
        }

        private void DrawCounts(Rect r)
        {
            string text =
                $"PERFECT+ {_judge.Counts[Grade.PerfectPlus]}\n" +
                $"PERFECT  {_judge.Counts[Grade.Perfect]}\n" +
                $"GREAT    {_judge.Counts[Grade.Great]}\n" +
                $"GOOD     {_judge.Counts[Grade.Good]}\n" +
                $"MISS     {_judge.Counts[Grade.Miss]}";
            GUI.Label(r, text, _small);
        }

        private const int SongRows = 7;
        // ジャケットは曲の一覧の左に、一覧と同じ高さで出す（合わせて画面の中央に寄せる）
        private const float JacketSize = SongRows * 70 - 10;
        private const float JacketX = 155;
        private const float SongListX = JacketX + JacketSize + 30;

        private void DrawJacket(Song song)
        {
            var frame = new Rect(JacketX, 250, JacketSize, JacketSize);
            GUI.color = new Color(1, 1, 1, 0.08f);
            GUI.DrawTexture(frame, Texture2D.whiteTexture);
            GUI.color = Color.white;
            var jacket = JacketOf(song);
            // 正方形でない画像も切らずに全体を見せる
            if (jacket != null) GUI.DrawTexture(frame, jacket, ScaleMode.ScaleToFit);
            else
            {
                GUI.color = new Color(1, 1, 1, 0.3f);
                GUI.Label(frame, "NO IMAGE", _small.Center());
                GUI.color = Color.white;
            }
        }

        private void DrawTitle()
        {
            GUI.color = Color.white;
            GUI.Label(new Rect(0, 90, 1920, 120), "NOLANE", _big);
            DrawJacket(_songs[_songIndex]);

            // 選んでいる曲を中心に前後の曲を並べる。右に難易度ごとのレベル
            int first = Mathf.Clamp(_songIndex - SongRows / 2, 0, Mathf.Max(0, _songs.Count - SongRows));
            var item = new GUIStyle(_mid) { alignment = TextAnchor.MiddleLeft, wordWrap = false, clipping = TextClipping.Clip };
            var itemWithArtist = new GUIStyle(item) { fontSize = 28 };
            var artist = new GUIStyle(item) { fontSize = 18, fontStyle = FontStyle.Normal };
            var picked = SelectedChart;
            const float cellWidth = 130;
            for (int i = first; i < Mathf.Min(_songs.Count, first + SongRows); i++)
            {
                var song = _songs[i];
                var r = new Rect(SongListX, 250 + (i - first) * 70, 1100, 60);
                bool selected = i == _songIndex;
                if (selected)
                {
                    GUI.color = new Color(1, 1, 1, 0.15f);
                    GUI.DrawTexture(r, Texture2D.whiteTexture);
                }
                GUI.color = selected ? Color.white : new Color(1, 1, 1, 0.55f);
                float cellsX = r.xMax - 12 - cellWidth * ChartLevel.DifficultyCount;
                float nameWidth = cellsX - r.x - 36;
                string name = (selected ? "▶ " : "   ") + song.Title;
                if (song.Artist == null) GUI.Label(new Rect(r.x + 24, r.y, nameWidth, r.height), name, item);
                else
                {
                    // アーティスト名のある曲は曲名を詰めて、その下に並べる
                    GUI.Label(new Rect(r.x + 24, r.y, nameWidth, 40), name, itemWithArtist);
                    GUI.Label(new Rect(r.x + 84, r.y + 36, nameWidth - 60, 24), song.Artist, artist);
                }
                for (int d = 0; d < ChartLevel.DifficultyCount; d++)
                {
                    var chart = song.Charts[d];
                    var cell = new Rect(cellsX + d * cellWidth, r.y, cellWidth - 8, r.height);
                    var color = DifficultyColors[d];
                    if (selected && chart == picked)
                    {
                        GUI.color = new Color(color.r, color.g, color.b, 0.35f);
                        GUI.DrawTexture(cell, Texture2D.whiteTexture);
                    }
                    color.a = chart == null ? 0.15f : selected ? 1f : 0.6f;
                    GUI.color = color;
                    GUI.Label(new Rect(cell.x, cell.y + 2, cell.width, 22), ChartLevel.Name((Difficulty)d), _diffName);
                    GUI.Label(new Rect(cell.x, cell.y, cell.width, cell.height - 2), chart == null ? "-" : ChartLevel.Format(chart.Info.Level), _diffLevel);
                }
            }
            GUI.color = Color.white;
            string detail = $"{DifficultyText(picked.Info)}   BPM {picked.Info.Bpm:0.##}   {picked.Name}";
            if (_songs.Count > SongRows) detail += $"   ({_songIndex + 1} / {_songs.Count})";
            GUI.Label(new Rect(0, 250 + SongRows * 70, 1920, 40), detail, _small.Center());

            if (_listWarning != null)
            {
                GUI.color = new Color(1f, 0.75f, 0.4f);
                GUI.Label(new Rect(160, 205, 1600, 40), _listWarning, new GUIStyle(_small) { fontSize = 20, alignment = TextAnchor.MiddleCenter });
                GUI.color = Color.white;
            }

            if (_notice != null)
            {
                GUI.color = new Color(1f, 0.45f, 0.45f);
                GUI.Label(new Rect(0, 790, 1920, 50), _notice, _small.Center());
                GUI.color = Color.white;
            }
            GUI.Label(new Rect(0, 850, 1920, 100),
                "↑↓: 曲を選ぶ   ←→: 難易度   Enter / Space: プレイ   C: 判定調整\n" +
                "[ ]: 打鍵音の音量   ハイスピード（↑↓）と判定オフセット（←→）はプレイ中に", _small.Center());
            DrawSettings();
        }

        private void DrawResult()
        {
            GUI.color = new Color(0, 0, 0, 0.75f);
            GUI.DrawTexture(new Rect(460, 160, 1000, 760), Texture2D.whiteTexture);
            GUI.color = Color.white;
            GUI.Label(new Rect(460, 200, 1000, 80), "RESULT", _mid);
            GUI.Label(new Rect(460, 290, 1000, 120), $"{System.Math.Min(100, _judge.Score):0.00}%", _big);
            GUI.Label(new Rect(460, 410, 1000, 60), $"MAX COMBO  {_judge.MaxCombo}", _mid);
            DrawCounts(new Rect(800, 500, 600, 220));
            GUI.color = DifficultyColors[(int)_playing.Info.Difficulty];
            GUI.Label(new Rect(460, 740, 1000, 50), $"{TitleText(_playing.Info)}   {DifficultyText(_playing.Info)}", _small.Center());
            GUI.color = Color.white;
            GUI.Label(new Rect(460, 820, 1000, 60), "R / Enter: リトライ   C: 判定調整   Esc: 曲選択", _small.Center());
            DrawSettings();
        }
    }

    internal static class GuiStyleExtensions
    {
        public static GUIStyle Center(this GUIStyle style) => new GUIStyle(style) { alignment = TextAnchor.MiddleCenter };
    }
}
