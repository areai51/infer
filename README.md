# infer

Run your own open AI model on a cloud GPU with one command, then use it in
[Pi](https://pi.dev) or [T3 Code](https://github.com/pingdotgg/t3code).

No servers to set up and no GPU to buy. infer rents a GPU from [Modal](https://modal.com),
starts the model on it, and gives you a private, OpenAI-compatible address and key.
The GPU switches itself off after 10 idle minutes, so you only pay while you use it.

## What you need

- [Node.js](https://nodejs.org) 20.17 or newer
- [Python](https://www.python.org/downloads/) (infer installs Modal's tool for you if it is missing)
- A free [Modal](https://modal.com) account (Modal bills GPU time by the second)

## Start

```bash
npm install -g @areai51/infer
infer start
```

infer walks you through everything:

1. **Connect Modal.** If you have not connected yet, sign in with your browser or paste a token.
2. **Pick a model.** Use the arrow keys and press Enter.
3. **Wait.** The first run downloads the model (a few minutes); later starts take about a minute.
4. **Use it.** infer prints your address and key, and can add the model to Pi for you.
   In Pi, choose it with `/model`. In T3 Code, choose the Pi agent, then the model.

Any app that supports "OpenAI-compatible" providers can use the printed address and key.

## Commands

| Command | What it does |
| --- | --- |
| `infer start` | Pick a model and start serving it |
| `infer start --model qwen4-35b-a3b` | Start a specific model without the menu |
| `infer models` | List the models you can run |
| `infer stop` | Shut the GPU down now |
| `infer logs [--follow]` | Show the GPU server's logs (stream live with `--follow`) |

## Models

| Id | Model | GPU |
| --- | --- | --- |
| `inkling-2-mini-pi` | [Inkling 2 Mini, tuned for Pi](https://huggingface.co/areai51/Inkling-2-Mini-pi-Q4_K_M) | A10 (24 GB) |
| `inkling-2-mini` | [Inkling 2 Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini) | A10 (24 GB) |
| `qwen3.8-27b` | [Qwen3.8 27B](https://huggingface.co/YTan2000/Qwen3.8-27B-TQ) | A10 (24 GB) |
| `qwen4-35b-a3b` | [Qwen4 35B A3B](https://huggingface.co/YTan2000/Qwen4.0-35B-A3B-TQ) | L40S (48 GB) |

Models are served with [tqLLM](https://tqllm.com).

### Add your own model

Create `~/.infer/models.json` with a list of models. A model with the same `id` as a
built-in one replaces it.

```json
[
  {
    "id": "my-model",
    "name": "My Model",
    "repo": "someone/My-Model-GGUF",
    "files": ["My-Model-Q4_K_M.gguf"],
    "path": "My-Model-Q4_K_M.gguf",
    "gpu": "A10",
    "contextWindow": 32768,
    "args": ["--jinja", "--context", "32768"]
  }
]
```

- `repo`: the Hugging Face repository to download.
- `files` (optional): which files to download. Leave it out to download the whole repository.
- `path`: the file (or folder) inside the download that tqLLM should load.
- `gpu`: a [Modal GPU type](https://modal.com/docs/guide/gpu), for example `A10`, `L40S`, or `A100`.
- `args`: extra [tqserve options](https://github.com/turbo-tan/tqllm/blob/main/docs/reference/options.md).

## Privacy and cost

- Your endpoint requires a [Modal proxy token](https://modal.com/settings/proxy-auth-tokens).
  Create one in Modal and enter its ID and secret as `wk-....ws-...` when prompted, or set
  `INFER_PROXY_TOKEN` for non-interactive use. infer stores it in `~/.infer/config.json`
  with owner-only permissions and uses it as the API key for clients. Anyone with this
  token can access endpoints in the Modal workspace or environment that accept it.
- Model files are kept in a Modal volume named `infer-models`, so they download only once.
  Modal may charge for storage. Delete the volume from the Modal dashboard to remove them.
- Only one GPU runs at a time. Starting a different model replaces the running one.

## License

MIT
