export function jsonResult(body,status=200,headers={}){
 return {body,status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':'*',...headers}};
}

export function toResponse({body,status,headers}){
 return new Response(body===null?null:JSON.stringify(body),{status,headers});
}
