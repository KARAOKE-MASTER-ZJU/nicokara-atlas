(function(){
 const key='nicokara-skin';
 function apply(value){const skin=value==='blue'?'blue':'pink';document.documentElement.dataset.skin=skin;return skin;}
 let saved;try{saved=localStorage.getItem(key);}catch{}
 apply(saved);
 window.NicokaraSkin={set(value){const skin=apply(value);try{localStorage.setItem(key,skin);}catch{}return skin;},get(){return document.documentElement.dataset.skin||'pink';}};
})();
