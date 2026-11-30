// Full-screen attachment viewer: photos, video, audio, PDFs and text open in
// place; everything can be shared or saved (Save Image, Save to Files…).
import { html, el, $, icon, openSheet, toast, haptic, fileSize, fileExt } from './ui.js';

// Only these are ever rendered from a blob on the app's own origin. Anything
// else (HTML, SVG documents, scripts) is offered as a download, never opened.
const PREVIEW = [
  [/^image\/(png|jpe?g|gif|webp|heic|heif|avif|bmp|svg\+xml)$/i, 'image'],
  [/^video\/(mp4|quicktime|webm|x-m4v)$/i, 'video'],
  [/^audio\//i, 'audio'],
  [/^application\/pdf$/i, 'pdf'],
  [/^text\/(plain|csv)$/i, 'text'],
];

const EXT_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv',
};

export function guessType(name, type) {
  const t = String(type || '').toLowerCase();
  if (t && t !== 'application/octet-stream') return t;
  return EXT_TYPES[fileExt(name).toLowerCase()] || 'application/octet-stream';
}

export function previewKind(type) {
  return PREVIEW.find(([re]) => re.test(type))?.[1] || null;
}

/**
 * file: { filename, type, size }
 * load: () => Promise<ArrayBuffer | Blob>   (bytes are fetched once, on open)
 */
export function openViewer(file, load) {
  const name = file.filename || 'file';
  const type = guessType(name, file.type);
  const kind = previewKind(type);
  let blob = null;
  let url = null;

  const view = el(html`<div class="sheet-inner file-viewer">
      <header class="sheet-bar">
        <button class="btn-text strong" data-act="close">Done</button>
        <div class="title">${name}</div>
        <button class="icon-btn end" data-act="share" aria-label="Share or save" disabled>${icon('share')}</button>
      </header>
      <div class="viewer-stage"><div class="center-load"><div class="spinner"></div></div></div>
      <footer class="viewer-foot">
        <span class="viewer-meta">${fileExt(name).toUpperCase()}${file.size ? ` · ${fileSize(file.size)}` : ''}</span>
        <button class="btn-pill" data-act="save" disabled>${icon('download', 'ico-sm')}<span>Save</span></button>
      </footer>
    </div>`);

  const sheet = openSheet({
    content: view,
    className: 'dark-sheet',
    label: name,
    onClosed: () => url && URL.revokeObjectURL(url),
  });
  const stage = $('.viewer-stage', view);
  const shareBtn = $('[data-act="share"]', view);
  const saveBtn = $('[data-act="save"]', view);
  $('[data-act="close"]', view).addEventListener('click', () => sheet.requestClose());

  Promise.resolve()
    .then(load)
    .then(async (data) => {
      // Unknown or risky types are stored as plain bytes so they can't run here.
      blob = new Blob([data], { type: kind ? type : 'application/octet-stream' });
      url = URL.createObjectURL(blob);
      shareBtn.disabled = false;
      saveBtn.disabled = false;
      stage.innerHTML = '';
      if (kind === 'image') {
        stage.append(el(html`<img class="viewer-img" src="${url}" alt="${name}" />`));
      } else if (kind === 'video') {
        stage.append(el(html`<video class="viewer-media" src="${url}" controls playsinline></video>`));
      } else if (kind === 'audio') {
        stage.append(el(html`<div class="viewer-file">${icon('file')}<audio src="${url}" controls></audio></div>`));
      } else if (kind === 'pdf') {
        stage.append(el(html`<iframe class="viewer-pdf" src="${url}" title="${name}"></iframe>`));
      } else if (kind === 'text') {
        const text = await blob.text();
        stage.append(el(html`<pre class="viewer-text selectable">${text.slice(0, 200_000)}</pre>`));
      } else {
        stage.append(
          el(html`<div class="viewer-file">
            <div class="viewer-file-icon">${fileExt(name)}</div>
            <div class="viewer-file-name">${name}</div>
            <div class="viewer-file-size">${fileSize(blob.size)}</div>
            <p>Tap Save or Share to keep this file or open it in another app.</p>
          </div>`),
        );
      }
    })
    .catch((err) => {
      stage.innerHTML = html`<div class="viewer-file">${icon('alert')}<p>${err.message || "Couldn't open this file."}</p></div>`.s;
    });

  // Share sheet on phones (Save Image, Save to Files, AirDrop, Messages…).
  shareBtn.addEventListener('click', async () => {
    if (!blob) return;
    haptic();
    const shareFile = new File([blob], name, { type: kind ? type : blob.type });
    if (navigator.canShare?.({ files: [shareFile] })) {
      try {
        await navigator.share({ files: [shareFile] });
      } catch (err) {
        if (err?.name !== 'AbortError') toast("Couldn't open the share sheet.", { error: true });
      }
    } else {
      download();
    }
  });
  saveBtn.addEventListener('click', () => {
    if (!blob) return;
    haptic();
    const shareFile = new File([blob], name, { type: kind ? type : blob.type });
    // Phones save through the share sheet; computers download.
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [shareFile] })) {
      navigator.share({ files: [shareFile] }).catch(() => {});
    } else {
      download();
    }
  });

  function download() {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
  }

  return sheet;
}
