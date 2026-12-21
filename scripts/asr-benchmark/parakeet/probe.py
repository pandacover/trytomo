"""Offline Parakeet TDT 110M int8. No audio capture, playback, IPC or actions."""
import sys,json,time,hashlib
from pathlib import Path
bench, folder = map(Path,sys.argv[1:3])
root=folder.parent
sys.path[:0]=[str(Path(__file__).resolve().parent),str(bench/'beam'),str(root/'zipformer')]
import collect
import run
import numpy as np
import worker
import sherpa_onnx
run.np=np
run.worker=worker
assert sherpa_onnx.__version__=="2.0.4"
for suite in ("pairs","regression"):
    collect.verify(root,suite)
for file,digest in {
'encoder.int8.onnx':'0f35509ddeb9b39002fb077d979a9fe74f06eb0bc4dd5c34f512f82e5111d657',
'decoder.int8.onnx':'f7c331c5504c2e593c76ed22b728e3f554af6c4a383dde862e719ced08b1da19',
'joiner.int8.onnx':'bf7dff69e9f2cdbe9943d70da358f38b361c115ba0105bae7e908e0d6ec782f6',
'tokens.txt':'450e56bd2f036fe5b6aa821865838cc5aa9d8b0106134ce9a9ba0664abe6cd10'}.items():
    with (folder/file).open('rb') as src: assert hashlib.file_digest(src,'sha256').hexdigest()==digest
class Model:
    def transcribe(self,a):
        s=recognizer.create_stream()
        s.accept_waveform(16000,a)
        recognizer.decode_stream(s)
        return s.result.text.strip()
start=time.perf_counter()
recognizer=sherpa_onnx.OfflineRecognizer.from_transducer(
    tokens=str(folder/'tokens.txt'),num_threads=2,provider='cpu',model_type='',
    **{p:str(folder/(p+'.int8.onnx')) for p in ['encoder','decoder','joiner']})
vad=worker.Silero(run.TINY)
model=Model()
print('Load ms',round((time.perf_counter()-start)*1000),run.memory(),flush=True)

if "--fresh" in sys.argv or "--pace" in sys.argv or "--routed" in sys.argv:
    from types import SimpleNamespace
    from measure import contextual,replay,trial,Paths
    names=worker.VOCABULARY+["Excel","Chrome"]
    tiny=worker.Moonshine(run.TINY,[])
    contextual.install(tiny,worker,names)
    router=collect.Router(tiny,names,"greedy")
    if "--fresh" in sys.argv:
        import search
        from routing import route as select
        timer=collect.FrameClock()
        replay.worker=SimpleNamespace(Session=router.session,VOCABULARY=worker.VOCABULARY)
        replay.np=np
        replay.time,replay.clock=timer,timer.clock
        paths=[]
        def decode(a):
            if not router.final:
                text=tiny.transcribe(a)
                paths.append(text)
                return text
            _,details=search.choose(tiny,a,"beam2",paths,names)
            top=details["candidates"][0]["text"]
            other=model.transcribe(a)
            result=select(top,other,paths,names)
            record.update(tiny=top,parakeet=other,partials=list(paths),routed=result)
            paths.clear()
            return result
        router.transcribe=decode
        with (folder/'fresh.jsonl').open('x',encoding='utf8') as out:
            for p in sorted((folder/'fresh').glob('*.wav')):
                record=dict(file=p.name,sha256=hashlib.sha256(p.read_bytes()).hexdigest())
                pcm,_=run.clip(p)
                result=replay.replay(router,vad,pcm,400)
                assert len([e for e in result["events"] if e["final"]])==1
                print(json.dumps(record),file=out,flush=True)
        sys.exit()
    from concurrent.futures import ThreadPoolExecutor
    from routing import route as select
    import search
    pool=ThreadPoolExecutor(max_workers=1)
    partial=[]
    def route(a):
        if not router.final:
            text=tiny.transcribe(a)
            partial.append(text)
            return text
        other=pool.submit(model.transcribe,a)
        _,details=search.choose(tiny,a,"beam2",partial,names)
        answer=select(details["candidates"][0]["text"],other.result(),partial,names)
        partial.clear()
        return answer
    routed="--routed" in sys.argv
    router.transcribe=route if routed else lambda audio: (model if router.final else tiny).transcribe(audio)
    replay.worker=SimpleNamespace(Session=router.session,VOCABULARY=worker.VOCABULARY)
    replay.np=np
    replay.Decisions=Paths
    print('two models',round((time.perf_counter()-start)*1000),run.memory(),flush=True)
    with (folder/('routed.jsonl' if routed else 'paced.jsonl')).open('x',encoding='utf8') as out:
        print(json.dumps(dict(file='silence',**trial(router,vad,bytes(320000)))), file=out,flush=True)
        for part in ('incremental','accuracy'):
            for p in sorted((root/part/'audio').glob('*.wav')):
                if int(p.stem[-2:]) not in (0,2,5,8,12,14,17,18,22,24,28,34): continue
                pcm,_=run.clip(p)
                print(json.dumps(dict(file=p.name,**trial(router,vad,pcm))),file=out,flush=True)
else:
    with (folder/'raw.jsonl').open('x',encoding='utf8') as out:
        for part in ('incremental','accuracy','beam',''):
            for p in sorted((root/part/'audio').glob('*.wav')):
                pcm,end=run.clip(p)
                result=run.trial(vad,model,pcm,end,False)
                print(json.dumps(dict(folder=part,file=p.name,**result)),file=out,flush=True)
