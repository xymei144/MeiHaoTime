'use strict';
const workerSource=__WORKER_SOURCE__;
function runCompute(raw,token){
  const worker=new Worker(URL.createObjectURL(new Blob([workerSource],{type:'text/javascript'})));
  let done=false;
  function finish(reply){if(done)return;done=true;worker.terminate();ComputeResult.finish(token,JSON.stringify(reply));}
  worker.onmessage=function(event){finish(event.data);};
  worker.onerror=function(event){event.preventDefault();finish({ok:false,error:String(event.message||('Worker 启动失败：'+event.type)).slice(0,512)});};
  worker.postMessage(JSON.parse(raw));
}
