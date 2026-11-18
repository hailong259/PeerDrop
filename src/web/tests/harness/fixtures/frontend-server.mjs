import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const [port,root,backend,runId]=process.argv.slice(2);
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};
const sockets=new Set();
function proxyHeaders(request) {
  const headers={...request.headers,'x-forwarded-proto':'https','x-forwarded-host':request.headers.host,'x-forwarded-for':request.socket.remoteAddress};
  delete headers['x-forwarded-port'];return headers;
}
const server=https.createServer({cert:fs.readFileSync(process.env.PEERDROP_CERT_PEM),key:fs.readFileSync(process.env.PEERDROP_KEY_PEM)},(request,response)=>{
  const url=new URL(request.url,'https://localhost');
  if(url.pathname==='/_harness/ready'){response.setHeader('Content-Type','application/json');response.end(JSON.stringify({service:'PeerDropFrontend',runId}));return;}
  if(/^\/(api|hubs|health)(\/|$)/.test(url.pathname)){
    const upstream=http.request(new URL(request.url,backend),{method:request.method,headers:proxyHeaders(request)},result=>{
      response.writeHead(result.statusCode,result.headers);result.pipe(response);
    });
    upstream.on('error',()=>{if(!response.headersSent)response.writeHead(502);response.end('Backend unavailable');});
    request.pipe(upstream);return;
  }
  let file;
  try {file=path.resolve(root,'.'+decodeURIComponent(url.pathname));}catch{response.writeHead(400).end();return;}
  if(!file.startsWith(path.resolve(root)+path.sep) && file!==path.resolve(root)){response.writeHead(403).end();return;}
  if(!fs.existsSync(file)||fs.statSync(file).isDirectory())file=path.join(root,'index.html');
  response.setHeader('Content-Type',mime[path.extname(file)]??'application/octet-stream');
  response.setHeader('Cache-Control','no-store');
  fs.createReadStream(file).on('error',()=>response.destroy()).pipe(response);
});
server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
server.on('upgrade',(request,client,head)=>{
  if(!request.url.startsWith('/hubs/peer')){client.destroy();return;}
  const upstream=http.request(new URL(request.url,backend),{headers:proxyHeaders(request)});
  upstream.on('upgrade',(response,socket,upstreamHead)=>{
    client.write(`HTTP/1.1 ${response.statusCode} Switching Protocols\r\n`);
    for(const [name,value] of Object.entries(response.headers))if(value!==undefined)client.write(`${name}: ${Array.isArray(value)?value.join(', '):value}\r\n`);
    client.write('\r\n');if(upstreamHead.length)client.write(upstreamHead);if(head.length)socket.write(head);
    client.pipe(socket).pipe(client);socket.on('error',()=>client.destroy());client.on('error',()=>socket.destroy());
    socket.on('close',()=>client.destroy());client.on('close',()=>socket.destroy());
  });
  upstream.on('response',response=>{client.end(`HTTP/1.1 ${response.statusCode}\r\nConnection: close\r\n\r\n`);response.resume();});
  upstream.on('error',()=>client.destroy());upstream.end();
});
server.listen(Number(port),'127.0.0.1');
process.on('SIGTERM',()=>{for(const socket of sockets)socket.destroy();server.close(()=>process.exit(0));});
