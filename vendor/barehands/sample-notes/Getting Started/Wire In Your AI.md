# Wire In Your AI

barehands has no AI inside it; it's a **body** waiting for a brain. On Jasper that brain is already Jasper — voice, memory, and the eye stay where they are. Any program that can write a tiny file or POST to localhost can also drive the board.

## The ring is a face (state files)

The ring polls the server, and the server reads three tiny files in `vendor/barehands/state/`:

- `state/state`: one word, `idle`, `listening`, `thinking`, or `speaking`
- `state/mood.json`: `{"mood": "green", "ts":}` (also `amber`, `red`)
- `state/wave.json`: `{"samples": [0..1 ×64], "ts":}` (the voice waveform, only read while speaking)

No files? The ring just breathes. Write `thinking` to `state/state` and watch it spin up.

## The board is a stage (the /cmd channel)

Jasper already throws cards onto the glass. You can also POST JSON to `http://127.0.0.1:8794/cmd` or use `vendor/barehands/bin/board.sh`:

- `{"a":"add_card","title":"IDEA","body":"..."}`: a glass card materializes
- `{"a":"add_img","src":"misc/chart.png"}`: an image from the media airlock
- `{"a":"hand","src":"models/engine.glb"}`: deliver a 3D model to your reach
- `{"a":"explode"}` / `{"a":"assemble"}`: part and rebuild a model
- `{"a":"yank","title":"IDEA"}`: take it back off the board, with attitude

`bin/board-state.sh` prints what's actually on the board.

This is not a Claude wizard and not a new memory vault. Jasper memory is unchanged.
