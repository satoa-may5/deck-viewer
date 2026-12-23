// Fixed-frame pan/zoom crop tool. The stage element defines the output aspect ratio;
// the user pans/zooms the image underneath it, and whatever is visible in the stage is the crop.
//
// 1つのstage要素につきインスタンスは1つだけ作り、画像を替えるときはloadFile()を
// 呼び直して使い回すこと(コンストラクタがstageにイベントを登録するため、作り直すと
// 古いインスタンスのリスナーが残って一緒に動き続ける)。
class CropTool {
  constructor(stageEl) {
    this.stage = stageEl;
    this.img = document.createElement("img");
    this.img.draggable = false;
    this.img.style.transformOrigin = "0 0";
    this.stage.innerHTML = "";
    this.stage.appendChild(this.img);

    this.scale = 1;
    this.minScale = 1;
    this.x = 0;
    this.y = 0;
    this.pointers = new Map(); // pointerId -> {x, y}
    this.dragStart = null;
    this.pinchStart = null;

    this._bindEvents();
  }

  loadFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      this.img.style.visibility = "hidden"; // 前回の画像が一瞬見えるのを防ぐ
      this.img.onload = () => {
        URL.revokeObjectURL(url); // 読み込み済みの画像はURLを破棄しても表示され続ける
        this._reset();
        this.img.style.visibility = "";
        resolve();
      };
      this.img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("画像を読み込めませんでした。ファイルが壊れているか、対応していない形式です。"));
      };
      this.img.src = url;
    });
  }

  _reset() {
    const stageW = this.stage.clientWidth;
    const stageH = this.stage.clientHeight;
    this.minScale = Math.max(stageW / this.img.naturalWidth, stageH / this.img.naturalHeight);
    this.scale = this.minScale;
    this.x = (stageW - this.img.naturalWidth * this.scale) / 2;
    this.y = (stageH - this.img.naturalHeight * this.scale) / 2;
    this._apply();
  }

  _apply() {
    const minX = this.stage.clientWidth - this.img.naturalWidth * this.scale;
    const minY = this.stage.clientHeight - this.img.naturalHeight * this.scale;
    this.x = Math.min(0, Math.max(minX, this.x));
    this.y = Math.min(0, Math.max(minY, this.y));
    this.img.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
  }

  // 画面上の点(clientX, clientY)の下にある絵の位置を動かさずに拡大・縮小する。
  _zoomAt(clientX, clientY, scale) {
    const rect = this.stage.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const next = Math.min(Math.max(scale, this.minScale), this.minScale * 4);
    const ratio = next / this.scale;
    this.x = px - (px - this.x) * ratio;
    this.y = py - (py - this.y) * ratio;
    this.scale = next;
    this._apply();
  }

  // 触れている指(ポインタ)の数が変わるたびに、そこを起点として測り直す。
  // こうしないと、2本指の拡大から1本離した瞬間に絵が飛ぶ。
  _restartGesture() {
    const pts = [...this.pointers.values()];
    this.dragStart = pts.length === 1 ? { ...pts[0], ox: this.x, oy: this.y } : null;
    this.pinchStart =
      pts.length === 2 ? { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), scale: this.scale } : null;
  }

  _bindEvents() {
    this.stage.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.stage.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this._restartGesture();
    });

    this.stage.addEventListener("pointermove", (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pinchStart && this.pinchStart.dist) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        this._zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, this.pinchStart.scale * (dist / this.pinchStart.dist));
      } else if (this.dragStart) {
        this.x = this.dragStart.ox + (e.clientX - this.dragStart.x);
        this.y = this.dragStart.oy + (e.clientY - this.dragStart.y);
        this._apply();
      }
    });

    const endPointer = (e) => {
      if (this.pointers.delete(e.pointerId)) this._restartGesture();
    };
    this.stage.addEventListener("pointerup", endPointer);
    this.stage.addEventListener("pointercancel", endPointer);

    this.stage.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this._zoomAt(e.clientX, e.clientY, this.scale * (1 - e.deltaY * 0.0015));
      },
      { passive: false }
    );
  }

  toBlob(outputWidth, outputHeight) {
    const canvas = document.createElement("canvas");
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const ctx = canvas.getContext("2d");
    // JPEGは透過を持てず、透明な部分がそのままだと真っ黒になる。
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outputWidth, outputHeight);

    const sourceX = -this.x / this.scale;
    const sourceY = -this.y / this.scale;
    const sourceW = this.stage.clientWidth / this.scale;
    const sourceH = this.stage.clientHeight / this.scale;

    ctx.drawImage(this.img, sourceX, sourceY, sourceW, sourceH, 0, 0, outputWidth, outputHeight);
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("画像の書き出しに失敗しました"))),
        "image/jpeg",
        0.9
      );
    });
  }
}
