import { describe, expect, it, vi } from 'vitest';
import { ComposerAttachments, ORPHAN_GRACE_MS, UPLOAD_DEADLINE_MS, UPLOAD_RETRY_MS, type AttachDeps } from './composerAttachments.svelte';
import type { Attachment } from './protocol/Attachment';
import { HttpError } from './transport/httpError';

// 入力欄の添付: 上げる・埋め込む・取り消す・送る・切り抜きのやり直し（通信と入力欄は差し替える）
const att = (name: string): Attachment => ({
  id: `id-${name}`,
  file_name: name,
  mime: 'image/png',
  size: 1,
  width: null,
  height: null,
  has_thumb: false,
  deleted: false,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

/** 通信の 1 回（完了・失敗は手で決める） */
function fakeUploads() {
  const handles: { resolve: (a: Attachment) => void; reject: (e: Error) => void; abort: ReturnType<typeof vi.fn> }[] = [];
  const upload = vi.fn(() => {
    const abort = vi.fn();
    let resolve!: (a: Attachment) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<Attachment>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    handles.push({ resolve, reject, abort });
    return { promise, abort };
  });
  return { upload, handles };
}

function setup(over: Partial<AttachDeps> = {}) {
  const net = fakeUploads();
  const deps: AttachDeps = {
    prepare: async (file) => file,
    upload: net.upload,
    discard: vi.fn(async () => {}),
    mark: vi.fn(),
    insert: vi.fn(() => true),
    replace: vi.fn(() => true),
    unembed: vi.fn(),
    readInfo: async () => null,
    preview: () => null,
    revoke: vi.fn(),
    toast: vi.fn(),
    ...over,
  };
  return { store: new ComposerAttachments(deps), deps, net };
}

const file = (name: string) => new File(['x'], name, { type: 'image/png' });

/** 猶予の計時を手で進める（実際の時間は待たない） */
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const list = new Map<number, { at: number; fn: () => void }>();
  return {
    set: (fn: () => void, ms: number) => {
      const id = ++seq;
      list.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (id: unknown) => {
      list.delete(id as number);
    },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...list]) {
        if (t.at <= now && list.has(id)) {
          list.delete(id);
          t.fn();
        }
      }
    },
    get pending() {
      return list.size;
    },
  };
}

describe('入力欄の添付', () => {
  it('[ ] | を含む名前は上げず、理由を出す（送る前に止める）', () => {
    const { store, deps, net } = setup();
    store.add([file('a[1].png')]);
    expect(deps.toast).toHaveBeenCalledWith(expect.stringContaining('[ ] |'));
    expect(store.items).toHaveLength(0);
    expect(net.handles).toHaveLength(0);
  });

  it('選んだら上げ、できたら本文に埋め込む（名前は返ってきたもの）', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png')]);
    await flush();
    expect(store.uploading).toBe(true);
    net.handles[0].resolve(att('a (2).png'));
    await flush();
    expect(deps.insert).toHaveBeenCalledWith('![[a (2).png]]');
    expect(store.uploading).toBe(false);
    expect(store.items[0]).toMatchObject({ status: 'ready', embed: '![[a (2).png]]' });
  });

  it('失敗したら理由を出し、再試行で上げ直す', async () => {
    const { store, net } = setup();
    store.add([file('a.png')]);
    await flush();
    net.handles[0].reject(new Error('容量が足りません'));
    await flush();
    expect(store.items[0]).toMatchObject({ status: 'failed', error: '容量が足りません' });
    expect(store.uploading).toBe(false);
    store.retry(store.items[0].key);
    await flush();
    expect(store.items[0].status).toBe('uploading');
    net.handles[1].resolve(att('a.png'));
    await flush();
    expect(store.items[0].status).toBe('ready');
  });

  it('アップロード中に取り消すと中止し、あとでできたものは入れずに消す', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png')]);
    await flush();
    const key = store.items[0].key;
    store.cancel(key);
    expect(net.handles[0].abort).toHaveBeenCalled();
    expect(store.items).toHaveLength(0);
    net.handles[0].resolve(att('a.png'));
    await flush();
    expect(deps.insert).not.toHaveBeenCalled();
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
  });

  it('できた添付を取り消すと、本文の埋め込みを外し、添付を消す', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    store.cancel(store.items[0].key);
    expect(deps.unembed).toHaveBeenCalledWith('![[a.png]]');
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
  });

  it('送るとき、本文に残った添付は一覧から外すだけ（消さない）。本文から消されていたものは消す', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png'), file('b.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    net.handles[1].resolve(att('b.png'));
    await flush();
    store.settle('文 ![[a.png]]');
    expect(deps.discard).toHaveBeenCalledTimes(1);
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'b.png' }));
    expect(store.items).toHaveLength(0);
  });

  it('names the attachments whose embed is in the body, to be sent with it', async () => {
    const { store, net } = setup();
    store.add([file('a.png'), file('b.png'), file('c.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    net.handles[1].resolve(att('b.png'));
    await flush();
    // b was taken out of the text, and c is not uploaded yet
    expect(store.attachedIn('文 ![[a.png]] ![[c.png]]')).toEqual(['id-a.png']);
  });

  it('送るとき、まだ上げられていない（失敗した）ものは一覧に残す', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png'), file('b.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    net.handles[1].reject(new Error('容量が足りません'));
    await flush();
    store.settle('文 ![[a.png]]');
    expect(deps.discard).not.toHaveBeenCalled();
    expect(store.items.map((s) => s.file.name)).toEqual(['b.png']);
    expect(store.items[0].status).toBe('failed');
  });

  it('切り抜きは、送れたあとなら上げ直して埋め込みを入れ替え、前のものは消す', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    const key = store.items[0].key;
    store.recrop(key, { x: 0, y: 0, w: 1, h: 1 } as never);
    await flush();
    expect(store.items[0].status).toBe('uploading');
    net.handles[1].resolve(att('a (2).png'));
    await flush();
    expect(deps.replace).toHaveBeenCalledWith('![[a.png]]', '![[a (2).png]]');
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
    expect(store.items[0]).toMatchObject({ status: 'ready', embed: '![[a (2).png]]' });
  });

  it('切り抜き: prepare は切り抜きの範囲を受け取り、上げるのは prepare が返した（切り抜いた）ファイル', async () => {
    const cropped = new File(['cut'], 'a.webp', { type: 'image/webp' });
    const prepare = vi.fn(async () => cropped);
    const { store, net } = setup({ prepare });
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    const rect = { x: 1, y: 2, w: 3, h: 4 };
    store.recrop(store.items[0].key, rect);
    await flush();
    expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'a.png' }), rect);
    expect(net.upload).toHaveBeenLastCalledWith(cropped, expect.any(Function), expect.any(String));
  });

  it('切り抜き: 一覧の見本は、切り抜いたファイルのものになり、前の見本は捨てる', async () => {
    const cropped = new File(['cut'], 'a.webp', { type: 'image/webp' });
    const preview = vi.fn((f: File) => (f === cropped ? 'blob:cut' : 'blob:orig'));
    const revoke = vi.fn();
    const { store, net } = setup({ prepare: async (f, crop) => (crop ? cropped : f), preview, revoke });
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    store.recrop(store.items[0].key, { x: 0, y: 0, w: 1, h: 1 });
    await flush();
    // 切り抜いたファイルを作ったら、見本はすぐ切り抜いたものになる（上げ終わるのを待たない）
    expect(store.items[0].preview).toBe('blob:cut');
    expect(revoke).toHaveBeenCalledWith('blob:orig');
    net.handles[1].resolve(att('a (2).webp'));
    await flush();
    expect(store.items[0].preview).toBe('blob:cut');
  });

  it('切り抜きの入れ替えができなかったら、前の画像・前の切り抜きに戻し、トーストで伝える（取り消して黙って元のままにしない）', async () => {
    const { store, deps, net } = setup({ replace: vi.fn(() => false) });
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    const before = store.items[0].embed;
    store.recrop(store.items[0].key, { x: 0, y: 0, w: 5, h: 5 });
    await flush();
    net.handles[1].resolve(att('a (2).png'));
    await flush();
    expect(store.items).toHaveLength(1);
    expect(store.items[0]).toMatchObject({ status: 'ready', embed: before, crop: null });
    expect(store.items[0].attachment?.file_name).toBe('a.png');
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a (2).png' }));
    expect(deps.discard).not.toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
    expect(deps.toast).toHaveBeenCalledWith(expect.stringContaining('本文に入れられませんでした'));
  });

  it('切り抜きのやり直しが失敗したら、前の切り抜きの表示に戻す', async () => {
    const { store, net } = setup({ prepare: vi.fn(async (f: File, crop: unknown) => { if (crop) throw new Error('canvas'); return f; }) });
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    store.recrop(store.items[0].key, { x: 0, y: 0, w: 5, h: 5 });
    await flush();
    expect(store.items[0]).toMatchObject({ status: 'ready', crop: null });
  });

  it('切り抜きのやり直しが失敗しても、前のもの（本文の埋め込み）は残す', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    store.recrop(store.items[0].key, null);
    await flush();
    net.handles[1].reject(new Error('通信できません'));
    await flush();
    expect(store.items[0]).toMatchObject({ status: 'ready', embed: '![[a.png]]' });
    expect(deps.toast).toHaveBeenCalled();
    expect(deps.discard).not.toHaveBeenCalled();
  });

  it('入力欄が無いとき（埋め込めない）は、新しい添付を入れずに消す', async () => {
    const { store, deps, net } = setup({ insert: vi.fn(() => false) });
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    expect(store.items).toHaveLength(0);
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
  });

  it('上げた添付は投稿前の印を付け、取り消したら外す。送ったものは印を残す（投稿の反映まで）', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png'), file('b.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    net.handles[1].resolve(att('b.png'));
    await flush();
    expect(deps.mark).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }), true);
    // 送る（a は本文に残り、b は本文に無いので消す）: a の印は残し、b の印は外す
    store.settle('![[a.png]]');
    expect(deps.mark).not.toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }), false);
    expect(deps.mark).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'b.png' }), false);
    expect(store.items).toHaveLength(0);
  });

  it('取り消し（×）は、その添付の印を外して消す', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    store.cancel(store.items[0].key);
    expect(deps.mark).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }), false);
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
  });

  it('画面を閉じるとき、途中のアップロードは中止する', async () => {
    const { store, net } = setup();
    store.add([file('a.png')]);
    await flush();
    store.dispose();
    expect(net.handles[0].abort).toHaveBeenCalled();
  });

  it('画面を閉じるとき、本文に無い添付は消し、本文にあるものは下書きに残すので消さない', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png'), file('b.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    net.handles[1].resolve(att('b.png'));
    await flush();
    store.sync('![[b.png]]');
    store.dispose();
    expect(deps.discard).toHaveBeenCalledTimes(1);
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
  });

  it('本文から埋め込みを消しても、すぐには消さない（猶予のあとに消す。一覧にはそのまま残る）', async () => {
    const timers = fakeTimers();
    const { store, deps, net } = setup({ timers });
    store.add([file('a.png'), file('b.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    net.handles[1].resolve(att('b.png'));
    await flush();
    // 利用者が a の埋め込みだけ消した（b は残っている）
    store.sync('![[b.png]]');
    expect(deps.discard).not.toHaveBeenCalled();
    timers.advance(ORPHAN_GRACE_MS);
    expect(deps.discard).toHaveBeenCalledTimes(1);
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
    expect(deps.discard).not.toHaveBeenCalledWith(expect.objectContaining({ file_name: 'b.png' }));
    expect(store.items.map((s) => s.file.name)).toEqual(['b.png']);
  });

  describe('Ctrl+Z などで埋め込みを戻したとき（送るまで消さない）', () => {
    it('猶予のあいだに本文へ戻ったら、消さずに残し、そのまま送れる', async () => {
      const timers = fakeTimers();
      const { store, deps, net } = setup({ timers });
      store.add([file('a.png')]);
      await flush();
      net.handles[0].resolve(att('a.png'));
      await flush();
      const embed = '![[a.png]]';
      store.sync('');
      timers.advance(ORPHAN_GRACE_MS - 1);
      store.sync(embed); // Ctrl+Z で戻した
      timers.advance(ORPHAN_GRACE_MS * 2);
      expect(deps.discard).not.toHaveBeenCalled();
      expect(store.items[0]).toMatchObject({ status: 'ready', embed });
      expect(store.find(store.items[0].key)?.embed).toBe(embed);
      // 送る（本文に埋め込みが残っている）: 一覧から外すだけで、消さない
      store.settle(`文 ${embed}`);
      expect(deps.discard).not.toHaveBeenCalled();
      expect(store.items).toHaveLength(0);
    });

    it('戻らなければ、猶予のあとに消す', async () => {
      const timers = fakeTimers();
      const { store, deps, net } = setup({ timers });
      store.add([file('a.png')]);
      await flush();
      net.handles[0].resolve(att('a.png'));
      await flush();
      store.sync('');
      timers.advance(ORPHAN_GRACE_MS - 1);
      expect(deps.discard).not.toHaveBeenCalled();
      timers.advance(1);
      expect(deps.discard).toHaveBeenCalledTimes(1);
      expect(store.items).toHaveLength(0);
    });

    it('猶予は、消されるたびに数え直す（戻してからまた消したら、そこから）', async () => {
      const timers = fakeTimers();
      const { store, deps, net } = setup({ timers });
      store.add([file('a.png')]);
      await flush();
      net.handles[0].resolve(att('a.png'));
      await flush();
      const embed = '![[a.png]]';
      store.sync(''); // t = 0
      timers.advance(30_000);
      store.sync(embed); // t = 30s 戻す
      timers.advance(10_000);
      store.sync(''); // t = 40s もう一度消す
      timers.advance(ORPHAN_GRACE_MS - 1); // t = 99.999s
      expect(deps.discard).not.toHaveBeenCalled();
      timers.advance(1); // t = 100s
      expect(deps.discard).toHaveBeenCalledTimes(1);
    });

    it('送信で本文に無いものは、待たずに消す（猶予のタイマーは残さない）', async () => {
      const timers = fakeTimers();
      const { store, deps, net } = setup({ timers });
      store.add([file('a.png')]);
      await flush();
      net.handles[0].resolve(att('a.png'));
      await flush();
      store.sync('');
      store.settle('別の文');
      expect(deps.discard).toHaveBeenCalledTimes(1);
      timers.advance(ORPHAN_GRACE_MS * 2);
      expect(deps.discard).toHaveBeenCalledTimes(1);
    });

    it('入力欄を空にした（下書きの破棄）ら、待たずに消す', async () => {
      const timers = fakeTimers();
      const { store, deps, net } = setup({ timers });
      store.add([file('a.png')]);
      await flush();
      net.handles[0].resolve(att('a.png'));
      await flush();
      store.sync('');
      store.dropUnsent('');
      expect(deps.discard).toHaveBeenCalledTimes(1);
      timers.advance(ORPHAN_GRACE_MS * 2);
      expect(deps.discard).toHaveBeenCalledTimes(1);
      expect(timers.pending).toBe(0);
    });

    it('接続先が変わったら、猶予のタイマーも止める（消さない）', async () => {
      const timers = fakeTimers();
      const { store, deps, net } = setup({ timers });
      store.add([file('a.png')]);
      await flush();
      net.handles[0].resolve(att('a.png'));
      await flush();
      store.sync('');
      store.forget();
      expect(timers.pending).toBe(0);
      timers.advance(ORPHAN_GRACE_MS * 2);
      expect(deps.discard).not.toHaveBeenCalled();
    });
  });

  it('埋め込みを消しても、アップロード中のものは対象外（終わったら入る）', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png')]);
    await flush();
    store.sync('');
    expect(deps.discard).not.toHaveBeenCalled();
    net.handles[0].resolve(att('a.png'));
    await flush();
    expect(deps.insert).toHaveBeenCalled();
  });

  it('切り抜きの入れ替えの途中で、入力欄の更新（sync）が来ても、その添付は取り消されない', async () => {
    const { store, deps, net } = setup({
      replace: vi.fn((from: string, to: string) => {
        // 入れ替えの最中に、入力欄が更新されたのと同じ（新しい埋め込みが入った本文）
        store.sync(`![[${to.slice(2, -2)}]]`);
        return true;
      }),
    });
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    store.recrop(store.items[0].key, null);
    await flush();
    net.handles[1].resolve(att('a (2).png'));
    await flush();
    expect(store.items).toHaveLength(1);
    expect(store.items[0]).toMatchObject({ status: 'ready', embed: '![[a (2).png]]' });
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'a.png' }));
  });

  it('接続先・利用者が変わったら一覧を捨てる（取り消しの通信は中止し、終わったものは入れない・消さない）', async () => {
    const { store, deps, net } = setup();
    store.add([file('a.png'), file('b.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    store.forget();
    expect(store.items).toHaveLength(0);
    expect(net.handles[1].abort).toHaveBeenCalled();
    net.handles[1].resolve(att('b.png'));
    await flush();
    expect(deps.insert).toHaveBeenCalledTimes(1);
    expect(deps.discard).not.toHaveBeenCalled();
  });
});

describe('an attachment that cannot reach the server', () => {
  const offline = () => new HttpError(0, 'network', 'ネットワークエラー');

  async function started() {
    const timers = fakeTimers();
    const s = setup({ timers });
    s.store.add([file('a.png')]);
    await flush();
    return { ...s, timers };
  }

  it('stays uploading and is tried again until it gets through', async () => {
    const { store, deps, net, timers } = await started();
    net.handles[0].reject(offline());
    await flush();
    expect(store.items[0]).toMatchObject({ status: 'uploading', error: null });
    expect(net.handles).toHaveLength(1);
    timers.advance(UPLOAD_RETRY_MS);
    await flush();
    expect(net.handles).toHaveLength(2);
    net.handles[1].resolve(att('a.png'));
    await flush();
    expect(store.items[0].status).toBe('ready');
    expect(deps.insert).toHaveBeenCalledTimes(1);
    expect(timers.pending).toBe(0);
  });

  it('is given up 60 seconds after the first failure, and a retry gets another 60 seconds', async () => {
    const { store, net, timers } = await started();
    for (let t = 0; t < UPLOAD_DEADLINE_MS; t += UPLOAD_RETRY_MS) {
      net.handles.at(-1)!.reject(offline());
      await flush();
      expect(store.items[0].status).toBe('uploading');
      timers.advance(UPLOAD_RETRY_MS);
      await flush();
    }
    expect(store.items[0]).toMatchObject({ status: 'failed', error: '送信できません' });
    expect(timers.pending).toBe(0);

    store.retry(store.items[0].key);
    await flush();
    net.handles.at(-1)!.reject(offline());
    await flush();
    expect(store.items[0].status).toBe('uploading');
    timers.advance(UPLOAD_RETRY_MS);
    await flush();
    net.handles.at(-1)!.resolve(att('a.png'));
    await flush();
    expect(store.items[0].status).toBe('ready');
  });

  it('is left to finish when it is getting through at the deadline', async () => {
    const { store, net, timers } = await started();
    net.handles[0].reject(offline());
    await flush();
    timers.advance(UPLOAD_RETRY_MS);
    await flush();
    (net.upload.mock.calls[1] as unknown as [File, (ratio: number) => void])[1](0.5);
    timers.advance(UPLOAD_DEADLINE_MS);
    expect(net.handles[1].abort).not.toHaveBeenCalled();
    net.handles[1].resolve(att('a.png'));
    await flush();
    expect(store.items[0].status).toBe('ready');
  });

  it('is not tried again after it was cancelled', async () => {
    const { store, net, timers } = await started();
    net.handles[0].reject(offline());
    await flush();
    store.cancel(store.items[0].key);
    expect(timers.pending).toBe(0);
    timers.advance(UPLOAD_DEADLINE_MS);
    await flush();
    expect(net.handles).toHaveLength(1);
  });
});

describe('an upload that is cut after it began', () => {
  const cut = () => new HttpError(0, 'unknown_outcome', 'x');
  const uploadIds = (net: ReturnType<typeof fakeUploads>) => net.upload.mock.calls.map((c) => (c as unknown as [File, unknown, string])[2]);

  async function started(repeatable: boolean) {
    const timers = fakeTimers();
    const s = setup({ timers, repeatable: () => repeatable });
    s.store.add([file('a.png'), file('b.png')]);
    await flush();
    return { ...s, timers };
  }

  it('is sent again under the same ID when the server stores an upload once', async () => {
    const { store, deps, net, timers } = await started(true);
    net.handles[0].reject(cut());
    await flush();
    expect(store.items[0]).toMatchObject({ status: 'uploading', error: null });
    timers.advance(UPLOAD_RETRY_MS);
    await flush();
    const [a, b, again] = uploadIds(net);
    expect(again).toBe(a);
    expect(b).not.toBe(a);
    net.handles[2].resolve(att('a.png'));
    await flush();
    expect(store.items[0].status).toBe('ready');
    expect(deps.insert).toHaveBeenCalledTimes(1);
    expect(deps.discard).not.toHaveBeenCalled();
  });

  it('keeps the ID on a retry by the user, and takes a new one for a new crop', async () => {
    const { store, net, timers } = await started(true);
    net.handles[0].reject(cut());
    await flush();
    timers.advance(UPLOAD_DEADLINE_MS);
    await flush();
    expect(store.items[0]).toMatchObject({ status: 'failed', error: '送信できません' });
    store.retry(store.items[0].key);
    await flush();
    expect(uploadIds(net).at(-1)).toBe(uploadIds(net)[0]);
    net.handles.at(-1)!.resolve(att('a.png'));
    await flush();
    store.recrop(store.items[0].key, { x: 0, y: 0, w: 1, h: 1 });
    await flush();
    expect(uploadIds(net).at(-1)).not.toBe(uploadIds(net)[0]);
  });

  it('is left to the user when the server would store it twice', async () => {
    const { store, net, timers } = await started(false);
    net.handles[0].reject(cut());
    await flush();
    expect(store.items[0]).toMatchObject({ status: 'failed', error: '送信できません' });
    timers.advance(UPLOAD_DEADLINE_MS);
    await flush();
    expect(net.handles).toHaveLength(2);
  });
});

describe('before the app quits for an update', () => {
  const stash = () => {
    let n = 0;
    return {
      put: vi.fn(async (_file: File): Promise<string | null> => `s${++n}`),
      delete: vi.fn(async (_id: string) => {}),
      claim: vi.fn((_id: string) => {}),
    };
  };

  it('writes a file as it is added, and drops the copy once it is attached or removed', async () => {
    const copies = stash();
    const { store, net } = setup({ stash: copies });
    store.add([file('a.png'), file('b.png')]);
    expect(copies.put).toHaveBeenCalledTimes(2);
    await flush();
    expect(store.items.map((x) => x.stashed)).toEqual(['s1', 's2']);
    net.handles[0].resolve(att('a.png'));
    await flush();
    expect(copies.delete).toHaveBeenCalledWith('s1');
    store.cancel(store.items[1].key);
    expect(copies.delete).toHaveBeenCalledWith('s2');
  });

  it('drops a copy that is written only after its file was attached', async () => {
    const copies = stash();
    let written!: (id: string) => void;
    copies.put.mockReturnValueOnce(new Promise((resolve) => (written = resolve)));
    const { store, net } = setup({ stash: copies });
    store.add([file('a.png')]);
    await flush();
    net.handles[0].resolve(att('a.png'));
    await flush();
    written('late');
    await flush();
    expect(copies.delete).toHaveBeenCalledWith('late');
  });

  it('takes over the copy of a restored file instead of writing it again', async () => {
    const copies = stash();
    const { store } = setup({ stash: copies });
    store.add([file('a.png')], ['kept']);
    await flush();
    expect(copies.claim).toHaveBeenCalledWith('kept');
    expect(copies.put).not.toHaveBeenCalled();
    expect((await store.putAside(0, 0)).map((f) => f.id)).toEqual(['kept']);
  });

  it('puts aside only the files that are not attached, and never attaches those after that', async () => {
    const { store, deps, net } = setup({ stash: stash() });
    store.add([file('done.png'), file('failed.png'), file('going.png')]);
    await flush();
    net.handles[0].resolve(att('done.png'));
    net.handles[1].reject(new Error('network'));
    await flush();
    const out = await store.putAside(0, 100);
    expect(out.map((f) => [f.id, f.name, f.type])).toEqual([
      ['s2', 'failed.png', 'image/png'],
      ['s3', 'going.png', 'image/png'],
    ]);
    expect(net.handles[2].abort).toHaveBeenCalled();
    // The server had it already when the upload was stopped
    net.handles[2].resolve(att('going.png'));
    await flush();
    expect(deps.insert).toHaveBeenCalledTimes(1);
    expect(deps.discard).toHaveBeenCalledWith(expect.objectContaining({ file_name: 'going.png' }));
    expect(store.items[2]).toMatchObject({ status: 'failed', error: '中断' });
  });

  it('gives uploads a moment to finish, so that they are in the draft', async () => {
    const { store, deps, net } = setup({ stash: stash() });
    store.add([file('a.png')]);
    await flush();
    const putting = store.putAside(1000, 100);
    net.handles[0].resolve(att('a.png'));
    expect(await putting).toEqual([]);
    expect(deps.insert).toHaveBeenCalledWith('![[a.png]]');
  });

  it('fails, and stops no upload, when a file cannot be written', async () => {
    const copies = stash();
    copies.put.mockImplementation(async (f) => (f.name === 'small.png' ? 's1' : null));
    const { store, net } = setup({ stash: copies });
    store.add([file('small.png'), file('huge.png')]);
    await flush();
    await expect(store.putAside(0, 100)).rejects.toThrow('not put aside');
    // Tried once more
    expect(copies.put).toHaveBeenCalledTimes(3);
    for (const handle of net.handles) expect(handle.abort).not.toHaveBeenCalled();
    expect(store.items.map((x) => x.status)).toEqual(['uploading', 'uploading']);
  });

  it('fails, and stops no upload, when a file is not written in time', async () => {
    const copies = stash();
    let written!: (id: string) => void;
    copies.put.mockReturnValueOnce(new Promise((resolve) => (written = resolve)));
    const { store, net } = setup({ stash: copies });
    store.add([file('huge.png')]);
    await flush();
    await expect(store.putAside(0, 50)).rejects.toThrow('not put aside');
    expect(net.handles[0].abort).not.toHaveBeenCalled();
    // The next try finds it written
    written('s9');
    expect((await store.putAside(0, 50)).map((f) => f.id)).toEqual(['s9']);
  });

  it('can retry a stopped upload, and drops the copy once attached or cancelled', async () => {
    const copies = stash();
    const { store, deps, net } = setup({ stash: copies });
    store.add([file('a.png'), file('b.png')]);
    await flush();
    await store.putAside(0, 100);
    store.retry(store.items[0].key);
    await flush();
    // The stopped upload fails late: the retry is not touched
    net.handles[0].reject(new Error('aborted'));
    await flush();
    expect(store.items[0].status).toBe('uploading');
    net.handles[2].resolve(att('a.png'));
    await flush();
    expect(deps.insert).toHaveBeenCalledWith('![[a.png]]');
    expect(copies.delete).toHaveBeenCalledWith('s1');
    store.cancel(store.items[1].key);
    expect(copies.delete).toHaveBeenCalledWith('s2');
  });

  it('tells what is written without stopping an upload (while the app is in the background)', async () => {
    const copies = stash();
    let written!: (id: string) => void;
    copies.put.mockReturnValueOnce(new Promise((resolve) => (written = resolve)));
    const { store, net } = setup({ stash: copies });
    store.add([file('a.png')]);
    await flush();
    expect(() => store.written()).toThrow('not put aside');
    written('s9');
    await flush();
    expect(store.written().map((f) => f.id)).toEqual(['s9']);
    expect(net.handles[0].abort).not.toHaveBeenCalled();
    expect(store.items[0].status).toBe('uploading');
  });

  it('saves a written file again without writing it twice (Android saves twice)', async () => {
    const copies = stash();
    const { store } = setup({ stash: copies });
    store.add([file('a.png')]);
    await flush();
    const first = await store.putAside(0, 100);
    expect(await store.putAside(0, 0)).toEqual(first);
    expect(copies.put).toHaveBeenCalledOnce();
  });

  it('interrupt stops the uploads and keeps their files to be retried (the app goes on, on Android)', async () => {
    const { store, net } = setup();
    store.add([file('a.png')]);
    await flush();
    store.interrupt();
    store.interrupt();
    expect(net.handles[0].abort).toHaveBeenCalledTimes(1);
    expect(store.items[0]).toMatchObject({ status: 'failed', error: '中断' });
  });
});
