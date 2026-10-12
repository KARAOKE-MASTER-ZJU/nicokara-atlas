// Shared browser/server change protocol. IDs identify records; fields are compared by value.
(function () {
  const groups = ['tags', 'tracks', 'versions', 'videos'];
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const clone = value => JSON.parse(JSON.stringify(value));
  const managedTag = (group, id) => group === 'tracks' && id === 'unrecorded' || group === 'videos' && id.startsWith('uploader-');
  function record(group, item) {
    const result = clone(item);
    if (Array.isArray(result.tagIds)) result.tagIds = [...new Set(result.tagIds.filter(id => !managedTag(group, id)))].sort();
    if (group === 'videos') delete result.reviewEligible;
    return result;
  }
  function equal(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => own(b, key) && equal(a[key], b[key]));
  }
  function diff(base, next) {
    const changes = [];
    for (const group of groups) {
      const manuallyArranged=new Set(next.tags.filter(item=>item.userEdited||item.sidebarScope||item.sidebarGroup).map(item=>item.id));
      const editable = item => group !== 'tags' || item.id !== 'unrecorded' && !item.id.startsWith('uploader-') || manuallyArranged.has(item.id);
      const before = new Map(base[group].filter(editable).map(item => [item.id, record(group, item)]));
      const after = new Map(next[group].filter(editable).map(item => [item.id, record(group, item)]));
      for (const [id, item] of before) {
        if (!after.has(id)) { changes.push({group, id, type: 'remove', before: clone(item)}); continue; }
        const fields = [];
        for (const field of new Set([...Object.keys(item), ...Object.keys(after.get(id))])) {
          if (field === 'id' || equal(item[field], after.get(id)[field]) && own(item, field) === own(after.get(id), field)) continue;
          fields.push({field, before: own(item, field) ? {value: clone(item[field])} : {}, after: own(after.get(id), field) ? {value: clone(after.get(id)[field])} : {}});
        }
        if (fields.length) changes.push({group, id, type: 'update', fields});
      }
      for (const [id, item] of after) if (!before.has(id)) changes.push({group, id, type: 'add', after: clone(item)});
    }
    return changes;
  }
  function validate(changes) {
    const seen = new Set();
    if (!Array.isArray(changes) || changes.length > 100000) throw new Error('变更列表无效');
    for (const change of changes) {
      if (!change || !groups.includes(change.group) || typeof change.id !== 'string' || !change.id || !['add', 'remove', 'update'].includes(change.type)) throw new Error('变更记录无效');
      const key = JSON.stringify([change.group, change.id]);
      if (seen.has(key)) throw new Error('变更记录重复');
      seen.add(key);
      if (change.type !== 'update') {
        const item = change.type === 'add' ? change.after : change.before;
        if (!item || item.id !== change.id) throw new Error('变更记录 ID 不匹配');
      } else {
        const fields = new Set();
        if (!Array.isArray(change.fields) || !change.fields.length) throw new Error('缺少字段变更');
        for (const entry of change.fields) {
          if (!entry || typeof entry.field !== 'string' || !entry.field || ['id', '__proto__', 'constructor', 'prototype'].includes(entry.field) || fields.has(entry.field) || !entry.before || !entry.after || typeof entry.before !== 'object' || typeof entry.after !== 'object') throw new Error('字段变更无效');
          fields.add(entry.field);
        }
      }
    }
  }
  function apply(current, changes) {
    validate(changes);
    const data = clone(current), conflicts = [];
    const maps = Object.fromEntries(groups.map(group => [group, new Map(data[group].map(item => [item.id, item]))]));
    for (const change of changes) {
      const map = maps[change.group], item = map.get(change.id);
      const issue = (field, before, local, remote) => conflicts.push({group: change.group, id: change.id, field, before, local, remote});
      if (change.type === 'add') {
        if (!item) map.set(change.id, clone(change.after));
        else if (!equal(record(change.group, item), record(change.group, change.after))) issue(null, {}, {value: change.after}, {value: item});
      } else if (change.type === 'remove') {
        if (item && !equal(record(change.group, item), record(change.group, change.before))) issue(null, {value: change.before}, {}, {value: item});
        else map.delete(change.id);
      } else if (!item) issue(null, {}, {value: change}, {});
      else for (const entry of change.fields) {
        const comparable = entry.field === 'tagIds' ? record(change.group, item) : item;
        const remote = own(comparable, entry.field) ? {value: comparable[entry.field]} : {};
        if (equal(remote, entry.after)) continue; // A lost response/repeated submission is harmless.
        if (!equal(remote, entry.before)) { issue(entry.field, entry.before, entry.after, remote); continue; }
        if (own(entry.after, 'value')) {
          const value = clone(entry.after.value);
          item[entry.field] = entry.field === 'tagIds' && Array.isArray(value)
            ? [...value, ...(item.tagIds || []).filter(id => managedTag(change.group, id))] : value;
        }
        else delete item[entry.field];
      }
    }
    for (const group of groups) data[group] = [...maps[group].values()];
    return {data, conflicts};
  }
  // Transport exact server records, including derived fields, without resending the entire library.
  function delta(base, next) {
    const result = {};
    for (const group of groups) {
      const previous = new Map(base[group].map(item => [item.id, item]));
      const ids = new Set(next[group].map(item => item.id));
      result[group] = {upsert: next[group].filter(item => !equal(previous.get(item.id), item)), remove: base[group].filter(item => !ids.has(item.id)).map(item => item.id)};
      const natural=base[group].filter(item=>ids.has(item.id)).map(item=>item.id).concat(next[group].filter(item=>!previous.has(item.id)).map(item=>item.id));
      const order=next[group].map(item=>item.id);
      if(!equal(natural,order))result[group].order=order;
    }
    return clone(result);
  }
  function applyDelta(base, delta) {
    const result = clone(base);
    for (const group of groups) {
      if (!delta[group] || !Array.isArray(delta[group].upsert) || !Array.isArray(delta[group].remove)) throw new Error('同步增量结果无效');
      const items = new Map(result[group].map(item => [item.id, item]));
      for (const id of delta[group].remove) items.delete(id);
      for (const item of delta[group].upsert) items.set(item.id, clone(item));
      if(delta[group].order){
        const order=delta[group].order;
        if(!Array.isArray(order)||order.length!==items.size||new Set(order).size!==items.size||order.some(id=>!items.has(id)))throw new Error('同步增量顺序无效');
        result[group]=order.map(id=>items.get(id));
      }else result[group] = [...items.values()];
    }
    return result;
  }
  window.NicokaraLibraryChanges = {diff, apply, equal, validate, delta, applyDelta};
})();
