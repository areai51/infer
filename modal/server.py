"""The Modal app that `infer start` deploys.

The CLI passes the chosen model and GPU as JSON in INFER_CONFIG and the endpoint's
API key in INFER_API_KEY. INFER_CONFIG is also baked into the image environment so
this module sees the same settings when Modal imports it inside the container.
"""

import json
import os
import subprocess

import modal

CONFIG_JSON = os.environ["INFER_CONFIG"]
CONFIG = json.loads(CONFIG_JSON)
MODEL = CONFIG["model"]

TQLLM_IMAGE = "ytan2000/tqllm:2.0.0"
MODELS_DIR = "/models"
MODEL_DIR = f"{MODELS_DIR}/{MODEL['id']}"
MARKER = f"{MODEL_DIR}/.infer-download.json"
PORT = 8086

app = modal.App("infer")
volume = modal.Volume.from_name("infer-models", create_if_missing=True)

download_image = (
    # Pinned: the default follows the user's local Python, which older Modal
    # workspace image builders may not support (e.g. 3.13 on builder 2023.12).
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("huggingface_hub>=0.34")
    .env({"INFER_CONFIG": CONFIG_JSON})
)

# tqLLM's own entrypoint starts the server from env vars and exits if the model is
# missing; clear it so Modal can run serve() instead.
server_image = (
    modal.Image.from_registry(TQLLM_IMAGE, add_python="3.12")
    .entrypoint([])
    .env({"INFER_CONFIG": CONFIG_JSON})
)


def _download_spec():
    return {"repo": MODEL["repo"], "files": MODEL.get("files")}


@app.function(image=download_image, volumes={MODELS_DIR: volume}, timeout=3 * 60 * 60)
def download():
    """Fetch the model weights into the shared volume once (CPU only, no GPU cost)."""
    from huggingface_hub import snapshot_download

    if os.path.exists(MARKER):
        with open(MARKER) as f:
            if json.load(f) == _download_spec():
                print(f"{MODEL['name']} is already downloaded.")
                return

    snapshot_download(MODEL["repo"], allow_patterns=MODEL.get("files"), local_dir=MODEL_DIR)
    with open(MARKER, "w") as f:
        json.dump(_download_spec(), f)
    volume.commit()
    print(f"{MODEL['name']} downloaded.")


@app.function(
    image=server_image,
    gpu=CONFIG["gpu"],
    volumes={MODELS_DIR: volume},
    secrets=[modal.Secret.from_dict({"INFER_API_KEY": os.environ.get("INFER_API_KEY", "")})],
    memory=32768,
    # Scale to zero after this much idle time, so an unused server costs nothing.
    scaledown_window=CONFIG["idleMinutes"] * 60,
    # Never start a second GPU: extra requests queue on the one server instead.
    max_containers=1,
    timeout=60 * 60,
)
@modal.concurrent(max_inputs=32)
@modal.web_server(port=PORT, startup_timeout=15 * 60)
def serve():
    api_key = os.environ["INFER_API_KEY"]
    if not api_key:
        raise RuntimeError("INFER_API_KEY is empty; refusing to serve without authentication.")

    subprocess.Popen(
        [
            "tqserve",
            "--model", os.path.join(MODEL_DIR, MODEL.get("path", "")),
            "--host", "0.0.0.0",
            "--port", str(PORT),
            "--name", MODEL["id"],
            "--api-key", api_key,
            *MODEL.get("args", []),
        ]
    )
