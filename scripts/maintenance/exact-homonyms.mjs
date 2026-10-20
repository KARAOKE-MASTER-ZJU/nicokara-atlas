export function exactHomonymGroups(tracks) {
 const groups=new Map();
 for(const track of tracks){if(!groups.has(track.title))groups.set(track.title,[]);groups.get(track.title).push(track);}
 return [...groups].filter(([,members])=>members.length>1).map(([title,tracks])=>({title,tracks}));
}
