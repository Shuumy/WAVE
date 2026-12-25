const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');

function fixture() {
  const sources = new Map(), recent = [], revoked = [];
  const audio = { setAttribute(){},addEventListener(){},pause(){},play:async () => {},load(){},removeAttribute(){this.src='';} };
  const ctx=vm.createContext({
    Audio:function(){return audio;},document:{addEventListener(){}},navigator:{},
    window:{location:{href:'https://wave.test/'}},
    URL:class extends URL {
      static createObjectURL(blob){return 'blob:'+blob;}
      static revokeObjectURL(src){revoked.push(src);}
    },
    DB:{getUserAudioBlob:id=>new Promise(resolve=>sources.set(id,resolve)),addRecent:async id=>recent.push(id)}
  });
  const player=vm.runInContext(fs.readFileSync('js/player.js','utf8')+';Player',ctx);
  return {player, audio, recent, revoked, finish:(id,blob=id)=>sources.get(id)(blob)};
}
test('a late read never replaces the latest audio or its history',async()=>{
  const {player,audio,recent,finish}=fixture();
  const a=player.play({id:'a'}),b=player.play({id:'b'});
  finish('b');await b;finish('a');await a;
  assert.equal(audio.src,'blob:b');assert.equal(player.getCurrentTrack().id,'b');
  assert.deepEqual(recent,['b']);
});
test('failed reads keep the old metadata; removing the playing file releases the URL',async()=>{
  const {player,audio,finish,revoked}=fixture();
  const a=player.play({id:'a'});finish('a');await a;
  const b=player.play({id:'b'});finish('b',null);await b;
  assert.equal(player.getCurrentTrack().id,'a');assert.equal(audio.src,'blob:a');
  player.discard('a');assert.equal(player.getCurrentTrack(),null);assert.deepEqual(revoked,['blob:a']);
});

test('next follows the visible shuffle queue; previous returns to the track we heard',async()=>{
  const {player,finish}=fixture();
  const tracks=['a','b','c','d'].map(id=>({id}));
  player.setQueue(tracks,1);
  const started=player.play(tracks[1]);finish('b');await started;
  player.toggleShuffle();
  const next=player.upcoming()[0];
  assert.deepEqual([...player.upcoming()].map(t=>t.id).sort(),['a','c','d']);
  const advance=player.next();finish(next.id);await advance;
  assert.equal(player.getCurrentTrack().id,next.id);
  const back=player.prev();finish('b');await back;
  assert.equal(player.getCurrentTrack().id,'b');
  player.toggleShuffle();
  assert.deepEqual([...player.upcoming()].map(t=>t.id),['c','d']);
});

test('missing audio leaves the previous selection and can be retried',async()=>{
  const {player,finish}=fixture();
  player.setQueue([{id:'a'},{id:'b'},{id:'c'}]);
  const start=player.choose('a');finish('a');await start;
  const fail=player.next();finish('b',null);await fail;
  assert.equal(player.getCurrentTrack().id,'a');
  assert.equal(player.upcoming()[0].id,'b');
  const retry=player.choose('b');finish('b');await retry;
  assert.equal(player.getCurrentTrack().id,'b');
  assert.equal(player.upcoming()[0].id,'c');
});
