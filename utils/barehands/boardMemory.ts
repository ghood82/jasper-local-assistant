export function createBoardMemoryActions(execute: (action: string, args: any) => Promise<any>) {
  const jobs = new Map<string, Promise<string>>();
  const saved = new Map<string, string>();
  return {
    remember(requestId: string, title: string, body: string, kind: string): Promise<string> {
      if (jobs.has(requestId)) return jobs.get(requestId)!;
      if (jobs.size >= 128) return Promise.reject(new Error('This board reached its save limit. Reopen it before saving more cards.'));
      const job = (async () => {
        if (!title.trim() && !body.trim()) throw new Error('The card is empty.');
        const result = await execute('create_memory', { title: title.trim() || body.trim().slice(0, 80), content: body.trim() || title.trim(),
          category: kind === 'note' ? 'general' : kind, source: 'air-glass', tags: ['air-glass', kind || 'note'] });
        const id = String(result?.memory?.id || result?.id || '').trim();
        if (result?.ok !== true || !id) throw new Error('Save was not acknowledged.');
        saved.set(requestId, id);
        return id;
      })();
      jobs.set(requestId, job);
      return job;
    },
    async undo(requestId: string) {
      const id = saved.get(requestId);
      if (!id) throw new Error('There is no acknowledged memory for this card.');
      const result = await execute('delete_memory_record', { id, kind: 'memory', confirmed: true });
      if (result?.ok !== true) throw new Error('Undo was not acknowledged.');
      saved.delete(requestId);
    },
  };
}
