// Offline browser regression: real CallCenterOverview + installed React/Recharts.
// Repeated statistics updates, period changes and resizes must not crash React.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), os = require('node:os');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const swc = require('next/dist/build/swc');
const WebSocket = require('next/dist/compiled/ws');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, browser, socket;
(async () => {
   const filename = 'app/(crm)/crm/parsing/CallCenterWorkspace.jsx';
   const { code } = await swc.transform(fs.readFileSync(filename, 'utf8'), {
      filename, jsc: { parser: { syntax: 'ecmascript', jsx: true }, target: 'es2020', transform: { react: { runtime: 'classic' } } }, module: { type: 'commonjs' },
   });
   const assets = {
      '/react.js': 'node_modules/react/umd/react.development.js',
      '/react-dom.js': 'node_modules/react-dom/umd/react-dom.development.js',
      '/react-is.js': 'node_modules/react-is/umd/react-is.development.js',
      '/recharts.js': 'node_modules/recharts/umd/Recharts.js',
   };
   const bootstrap = `
      const theme = {text:'#fff',textSoft:'#aaa',border:'#333',accent:'#80f',bgPanel:'#111'};
      const material = new Proxy({}, {get(_, name) {
         if (name === '__esModule') return false;
         return ({children, onClick, sx}) => React.createElement(name === 'Button' ? 'button' : 'div', {
            onClick, style: {height: typeof sx?.height === 'number' ? sx.height : undefined, minWidth: 0}
         }, children);
      }});
      window.exports = {};
      window.require = name => {
         if (name === 'react') return React;
         if (name === 'recharts') return Recharts;
         if (name === '@mui/material') return material;
         if (name.includes('CRMThemeContext')) return {useCRMTheme: () => ({theme,mode:'dark'})};
         if (name.startsWith('@mui/icons-material/')) return {__esModule:true,default:() => null};
         if (name.endsWith('callCenter')) return {};
         if (name.endsWith('callRequests.mjs')) return {isTrainee: actor => actor?.role === 'trainee'};
         throw Error('Unexpected browser dependency: ' + name);
      };
   `;
   const harness = `
      function Harness() {
         const [revision, setRevision] = React.useState(0), [days, setDays] = React.useState(1);
         window.setChartRevision = setRevision;
         window.chartDays = days;
         const length = revision % 19 === 0 ? 0 : revision % 19 === 1 ? 1 : days === 1 ? 24 : days;
         const chart = Array.from({length}, (_, i) => ({label:String(i), attempts:(i + revision) % 9, reached:(i + revision) % 4}));
         return React.createElement(exports.CallCenterOverview, {
            workspace:{data:{chart,stats:{attempts:revision,reached:revision,unique:revision},queue:{}},days,setDays,lastSync:Date.now()},
            queue:'all',onQueueChange:()=>{}
         });
      }
      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Harness)));
   `;
   server = http.createServer((req, res) => {
      if (assets[req.url]) { res.setHeader('Content-Type', 'application/javascript'); return res.end(fs.readFileSync(assets[req.url])); }
      if (req.url === '/test.js') { res.setHeader('Content-Type', 'application/javascript'); return res.end(bootstrap + '\n' + code + '\n' + harness); }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<div id="root" style="width:900px"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script src="/react-is.js"></script><script src="/recharts.js"></script><script src="/test.js"></script>');
   });
   await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
   const base = `http://127.0.0.1:${server.address().port}`;
   browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new','--disable-gpu','--no-first-run','--disable-extensions','--disable-background-networking','--remote-debugging-port=9354',`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(),'karamax-chart-'))}`,'about:blank'], {windowsHide:true,stdio:'ignore'});
   let targets;
   for (let i = 0; i < 40; i++) { try { targets = await fetch('http://127.0.0.1:9354/json/list', {signal:AbortSignal.timeout(1000)}).then(response => response.json()); if (targets.length) break; } catch {} await wait(250); }
   assert.ok(targets?.length, 'Chrome must start');
   socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
   await new Promise((resolve,reject) => { socket.once('open',resolve);socket.once('error',reject); });
   let sequence = 0; const pending = new Map(), errors = [];
   socket.on('message', raw => {
      const message = JSON.parse(raw);
      if (message.id) { const task=pending.get(message.id); if(task) {pending.delete(message.id);message.error ? task.reject(Error(JSON.stringify(message.error))) : task.resolve(message.result);} }
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map(arg=>arg.value||arg.description).join(' '));
   });
   const cdp = (method,params={}) => new Promise((resolve,reject) => {const id=++sequence;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
   const evaluate = async expression => {const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.text);return result.result.value;};
   await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Page.navigate',{url:base});
   let ready = false;
   for(let i=0;i<100;i++){if(await evaluate('!!window.setChartRevision')){ready=true;break;}await wait(100);}
   assert.ok(ready, 'Real overview must mount');
   await evaluate(`(async()=>{
      for (const period of ['Сьогодні','7 днів','30 днів']) {
         [...document.querySelectorAll('button')].find(button=>button.textContent===period).click();
         for(let i=1;i<=45;i++) {
            document.getElementById('root').style.width = i%2 ? '900px' : '340px';
            ReactDOM.flushSync(()=>window.setChartRevision(i));
            await new Promise(resolve=>setTimeout(resolve,25));
         }
      }
   })()`);
   await wait(100);
   assert.equal(await evaluate('window.chartDays'),30);
   assert.equal(await evaluate('document.querySelectorAll(".recharts-area-curve").length'),2,'Both real chart series must remain rendered after updates');
   assert.deepEqual(errors,[],'No React update-depth errors during polling, period changes or resizing');
   console.log('PASS: real call-center chart survives 135 statistics updates, empty/single-point data, three periods, StrictMode and repeated resize.');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
   if(socket?.readyState===WebSocket.OPEN)socket.close();browser?.kill();
   server?.closeAllConnections();if(server)await new Promise(resolve=>server.close(resolve));
});
