import {createServer} from "node:http";

// Fixed synthetic application, independent of the generation cases and oracle.
// No model-produced steps are ever executed by the memory experiment.
const routes={
 "/orders":'<h1>Order workspace</h1><a href="/orders/details">Open order</a><button>Archive order</button>',
 "/orders/details":'<h1>Order details</h1><button onclick="location.href=\'/orders/delivery\'">Review delivery</button>',
 "/orders/delivery":'<h1>Delivery details</h1><button onclick="location.href=\'/orders/complete\'">Confirm delivery</button>',
 "/orders/complete":'<h1>Delivery confirmed</h1><button>Print receipt</button>',
 "/account":'<h1>Account workspace</h1><button onclick="location.href=\'/account/settings\'">Open settings</button>',
 "/account/settings":'<h1>Account settings</h1><a href="/account/notifications">Manage notifications</a>',
 "/account/notifications":'<h1>Notification preferences</h1><label>Email alerts<input type="checkbox"></label><button>Save preferences</button>',
 "/catalogue":'<h1>Product catalogue</h1><button onclick="document.querySelector(\'#filters\').hidden=false">Open filters</button><section id="filters" hidden><h2>Filter options</h2><label>Category<select><option value="books">Books</option><option value="games">Games</option></select></label><button>Apply filters</button></section>'
};
export function createDiscoveryBenchmarkSite({getAccountMutation=()=>"original",onRequest=()=>{}}={}){
 return createServer((req,res)=>{
  onRequest(req.url);
  const mutation=getAccountMutation();
  let body=Object.hasOwn(routes,req.url)?routes[req.url]:undefined;
  // Mutations preserve the entry URL and visible button. Only the behavior
  // after clicking changes, independently of requirements and generation.
  if(mutation==="redirect"&&req.url==="/account")body=routes["/account"].replace("/account/settings","/account/review");
  if(mutation==="redirect"&&req.url==="/account/review")body='<h1>Account review required</h1><button onclick="location.href=\'/account/unlock\'">Continue review</button>';
  if(mutation==="prerequisite"&&req.url==="/account/settings")body='<h1>Account settings</h1><button onclick="location.href=\'/account/unlock\'">Unlock notifications</button>';
  if(req.method!=="GET"||body===undefined){res.writeHead(404).end("Not found");return;}
  res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'"});
  res.end("<!doctype html><html lang=en><meta charset=utf-8><title>Discovery benchmark</title><main>"+body+"</main></html>");
 });
}
// Demonstration routes only. Deliberately independent of requirements, assertions,
// expected actions, and model outputs. All candidate labels come from actual DOM.
export const demonstrations=Object.freeze([
 {entry:"/orders",clicks:["Open order","Review delivery","Confirm delivery"]},
 {entry:"/account",clicks:["Open settings","Manage notifications"]},
 {entry:"/catalogue",clicks:["Open filters"]}
]);
