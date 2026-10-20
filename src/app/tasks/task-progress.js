// Keep live action buttons and focus when only task counters/text change.
function updateTaskProgress(host,structure,markup){
  if(host.taskStructure!==structure){host.innerHTML=markup;host.taskStructure=structure;return;}
  const template=document.createElement('template');template.innerHTML=markup;
  for(const selector of ['.vocal-progress-heading strong','.vocal-progress-heading > span','.job-metrics b','.job-current']){
    const source=template.content.querySelectorAll(selector);
    host.querySelectorAll(selector).forEach((node,index)=>{if(source[index]&&node.textContent!==source[index].textContent)node.textContent=source[index].textContent;});
  }
  const source=template.content.querySelectorAll('progress');
  host.querySelectorAll('progress').forEach((node,index)=>{if(source[index]){node.max=source[index].max;node.value=source[index].value;}});
}
