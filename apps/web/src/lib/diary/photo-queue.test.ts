import { describe, expect, it } from 'vitest';
import { PhotoQueue, type PhotoSend } from './photo-queue';

const file = (name: string) => new File(['x'], name, { type: 'image/jpeg' });

describe('PhotoQueue (DI-1, HW-17)', () => {
  it('keeps photos while there is no sender or no connection, then sends them in order', async () => {
    let online = false;
    const q = new PhotoQueue(() => online);
    const sent: string[] = [];
    q.add('e1', file('a'), []);
    q.add('e1', file('b'), ['e2']);
    expect(q.snapshot().items.map((p) => p.file.name)).toEqual(['a', 'b']);

    const detach = q.attach(async (p) => {
      sent.push(`${p.entryId}:${p.file.name}:${p.copyTo.join()}`);
      return 'sent';
    });
    await q.flush();
    expect(sent).toEqual([]);

    online = true;
    await q.flush();
    expect(sent).toEqual(['e1:a:', 'e1:b:e2']);
    expect(q.snapshot()).toEqual({ items: [], sending: false });
    detach();
  });

  it('stops at the first offline answer and keeps it and what follows', async () => {
    const q = new PhotoQueue(() => true);
    let answers: ('sent' | 'offline' | 'dropped')[] = ['sent', 'offline'];
    const send: PhotoSend = async () => answers.shift() ?? 'sent';
    q.add('e1', file('a'), []);
    q.add('e1', file('b'), []);
    q.add('e1', file('c'), []);
    q.attach(send);
    await q.flush(); // the turn attach started
    expect(q.snapshot().items.map((p) => p.file.name)).toEqual(['b', 'c']);

    answers = ['dropped', 'sent'];
    await q.flush();
    expect(q.snapshot().items).toEqual([]);
  });

  it('sends a photo added while another is uploading in the same turn, never twice at once', async () => {
    const q = new PhotoQueue(() => true);
    let release!: () => void;
    const order: string[] = [];
    let running = 0;
    q.attach(async (p) => {
      running += 1;
      expect(running).toBe(1);
      order.push(p.file.name);
      if (p.file.name === 'a') await new Promise<void>((r) => (release = r));
      running -= 1;
      return 'sent';
    });
    q.add('e1', file('a'), []);
    expect(q.snapshot().sending).toBe(true);
    q.add('e1', file('b'), []);
    const turn = q.flush(); // the running turn, not a second one
    release();
    await turn;
    expect(order).toEqual(['a', 'b']);
    expect(q.snapshot()).toEqual({ items: [], sending: false });
  });

  it('a detached sender sends nothing more', async () => {
    const q = new PhotoQueue(() => true);
    const sent: string[] = [];
    const detach = q.attach(async (p) => {
      sent.push(p.file.name);
      return 'sent';
    });
    detach();
    q.add('e1', file('a'), []);
    await q.flush();
    expect(sent).toEqual([]);
    expect(q.snapshot().items).toHaveLength(1);
  });
});
