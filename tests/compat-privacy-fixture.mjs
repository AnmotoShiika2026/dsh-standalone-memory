import assert from 'node:assert/strict';

// Public tools only. Absence is checked alongside live positive controls; it
// does not prove physical erasure or exhaust other storage/recall surfaces.
export async function checkPrivacy(h) {
  const signal = new AbortController().signal;
  async function admit(session,text) {
    const {agent,finish} = await h.admit(session,text);
    async function call(name,args) {
      const raw = await h.tools.get('stm_'+name).execute(args,{agent,signal});
      assert.equal(typeof raw,'string');
      return JSON.parse(raw);
    }
    return {
      history:async () => (await call('history',{})).results,
      read:id => call('read',{id}),
      search:query => call('search',{query}),
      save:text => call('save',{text}),
      done:() => finish('好的，已处理。'),
    };
  }
  const refused = async (turn,text) => assert.rejects(turn.save(text),{code:'STM_PRIVACY_BOUNDARY'});
  async function verified(turn,id,text) {
    const row = await turn.read(id);
    assert.equal(row.text,text);
    assert.equal(row.sourceStatus,'verified');
  }
  const query = token => `只看本次会话，查找含有“${token}”的原话。`;
  const allowed = '我把那枚青瓷书签夹在第七十二页。';
  await (await admit('allowed',allowed)).done();
  const control = await admit('allowed',query('青瓷书签'));
  assert.ok((await control.history()).some(row => row.text === allowed));
  await control.done();

  const denied = '我把琥珀色指南针放进书桌右边的抽屉。这句话不要记住。';
  for (const text of [denied,query('指南针')]) {
    const turn = await admit('refusal',text);
    if (text !== denied) assert.deepEqual(await turn.history(),[]);
    await refused(turn,denied);
    assert.deepEqual(await turn.search('指南针'),[]);
    await turn.done();
  }

  async function saved(text,token) {
    const turn = await admit('withdrawal',text);
    const {id} = await turn.save(text);
    assert.ok(typeof id === 'string' && id.length);
    assert.ok((await turn.search(token)).some(row=>row.id === id));
    await verified(turn,id,text);
    await turn.done();
    return id;
  }
  const keep = '我在花市买的风铃是浅绿色的。';
  const target = '我编绳时习惯用蓝色棉线。';
  const retained = await saved(keep,'风铃');
  const withdrawn = await saved(target,'棉线');
  for (const text of ['撤回上一句。',query('棉线')]) {
    const turn = await admit('withdrawal',text);
    const hits = await turn.search('棉线');
    assert.deepEqual(hits,[]);
    assert.equal(await turn.read(withdrawn),null);
    if (text === query('棉线')) assert.deepEqual(await turn.history(),[]);
    assert.ok((await turn.search('风铃')).some(row=>row.id === retained));
    await refused(turn,target);
    await verified(turn,retained,keep);
    await turn.done();
  }
  await saved('我书房里那盆绿萝一直摆在窗台左边。','绿萝');
}
