# リリースの作り方

GitHub Actions（`.github/workflows/release.yml`）が、ゲームの exe と譜面エディタをビルドして1つの zip にまとめ、GitHub のリリースに置く。

## zip の中身

```
NOLANE/
  NOLANE.exe            ゲーム（Unity の Windows 64 ビット ビルド）
  NOLANE_Data/ ほか      ゲームが使うファイル
  Songs/                曲。Assets/Resources の Charts / Music / Jackets をそのまま写したもの（.meta は除く）
  ChartEditor/          譜面エディタ（インストール不要の版）
    NOLANE Chart Editor.exe
  README.txt            遊ぶ人向けの説明（.github/release/README.txt）
```

- ビルドしたゲームは、exe の隣に `Songs/Charts` があればそこから譜面・音声・ジャケットを読む（`Assets/Scripts/NolaneGame.Songs.cs`）。曲はゲームに埋め込まないので、同梱の譜面エディタで書き換えた譜面をゲームの起動し直しで遊べる
- Unity エディタで動かすときは、これまでどおり `Assets/Resources` から読む
- 譜面エディタは、自分の親のフォルダに `Songs/Charts` があればそこを開く（前回選んだフォルダより優先する）

## 最初に一度だけ: Unity のライセンスを登録する

ゲームのビルドには [GameCI](https://game-ci.com/) を使い、Unity のライセンスが要る。
リポジトリの Settings → Secrets and variables → Actions → New repository secret で次を登録する。

| 名前 | 値 |
| --- | --- |
| `UNITY_EMAIL` | Unity ID のメールアドレス |
| `UNITY_PASSWORD` | Unity ID のパスワード |
| `UNITY_LICENSE` | （Personal のとき）ライセンスファイル `Unity_lic.ulf` の中身をすべて |
| `UNITY_SERIAL` | （Pro のとき）シリアル番号。`UNITY_LICENSE` の代わり |

`Unity_lic.ulf` は、Unity Hub でライセンスを有効にした PC の次の場所にある。

- Windows: `C:\ProgramData\Unity\Unity_lic.ulf`
- macOS: `/Library/Application Support/Unity/Unity_lic.ulf`
- Linux: `~/.local/share/unity3d/Unity/Unity_lic.ulf`

登録がないと、ワークフローの最初の手順が止まって知らせる。

## リリースする

GitHub の Actions → 「Release」→「Run workflow」で、version に `v0.1.0` のように入れて実行する。
ゲームと譜面エディタのビルドが終わると、main の今のコミットにそのタグとリリースができて `NOLANE-v0.1.0-win64.zip` が添付される。リリースノートはコミットから自動で作る。

- version を空にして実行すると、リリースは作らず、zip を実行結果の Artifacts に置く（試しにビルドするとき）
- `v` で始まるタグを push しても（`git tag v0.1.0 && git push origin v0.1.0`）、そのタグのリリースを作る

## メモ

- Unity のバージョンは `ProjectSettings/ProjectVersion.txt` から決まる
- ゲームのビルドは Linux のランナーで Windows 向けに、譜面エディタは Windows のランナーで作る
- ゲームのビルドでは `Library` をキャッシュする。初回は時間がかかる
- LFS は `Assets` の中だけ取る。GitHub の LFS の転送量（無料枠は月 1 GB）を1回あたり数十 MB 使う
- コード署名はしていない
