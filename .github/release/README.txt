NOLANE
======

Windows 10 / 11（64 ビット）で遊べます。インストールは要りません。zip をすべて展開してから使ってください。

フォルダの中身
--------------

  NOLANE.exe        ゲーム本体
  Songs/            曲のフォルダ。ゲームは起動時にここから読みます
    Charts/           譜面（<名前>.txt）
    Music/            音声（.wav .ogg .mp3）
    Jackets/          ジャケット画像（.png .jpg）。音声と同じ名前
  ChartEditor/      譜面エディタ
    NOLANE Chart Editor.exe

遊び方
------

NOLANE.exe を起動します。

  曲選択    ↑ ↓ で曲、← → で難易度、Enter / Space で開始、C で判定調整
  プレイ    S D F J K L（標準の4レーンは D F J K）、Esc で中断
  中断中    Enter / Space で続ける、R でやり直し、Esc で曲選択に戻る
  結果      R / Enter でリトライ、C で判定調整、Esc で曲選択に戻る
  設定      プレイ中の ↑ ↓ でハイスピード、← → で判定オフセット（Shift で細かく）、
            [ ] で打鍵音の音量

譜面エディタ
------------

ChartEditor/NOLANE Chart Editor.exe を起動すると、このフォルダの Songs を開きます。
書き換えた譜面や足した曲は、ゲームを起動し直すと曲選択に出ます。
使い方は https://github.com/Qman11010101/NOLANE/blob/main/ChartEditor/README.md
譜面の書式は https://github.com/Qman11010101/NOLANE/blob/main/Docs/ChartFormat.md

注意
----

コード署名をしていないので、初回の起動で Windows SmartScreen の警告が出ることがあります。
「詳細情報」→「実行」で起動できます。
