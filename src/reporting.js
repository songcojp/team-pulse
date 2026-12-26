// Keep a branch together. Give its larger subtrees spare columns, or stack
// whole sibling subtrees when there are more siblings than columns.
function partition(children, columns) {
  if (children.length <= columns) {
    const groups = children.map(child => ({items:[child],span:1}))
    for (let i=groups.length;i<columns;i++) {
      const weight = group => group.items[0].size/group.span
      const largest = groups.reduce((a,b) => weight(a) >= weight(b) ? a : b)
      largest.span++
    }
    return groups
  }
  const groups = []
  let start = 0, remaining = children.reduce((sum,n) => sum+n.size,0)
  for (let i=0;i<columns;i++) {
    const target = remaining/(columns-i)
    let end = start+1, size = children[start].size
    while (end < children.length-(columns-i-1) &&
      (i === columns-1 || size + children[end].size/2 <= target)) {
      size += children[end++].size
    }
    groups.push({items:children.slice(start,end),span:1})
    remaining -= size
    start = end
  }
  return groups
}

export function reportLayout(ids, parents, maxColumns) {
  const nodes = new Map(ids.map(id => [id,{id,children:[],size:1}]))
  const owner = {id:null,children:[],size:0}
  const unassigned = {id:undefined,children:[],size:0}
  for (const node of nodes.values()) {
    const parent = parents.get(node.id)
    const root = parent === null ? owner : nodes.get(parent) || unassigned
    root.children.push(node)
  }
  const pitch = 246, inset = 12, card = 218
  const positions = new Map(), edges = []
  const roots = unassigned.children.length ? [owner,unassigned] : [owner]
  // Iterative size calculation also supports a long chain on compact screens.
  const ordered = [...roots]
  for (const n of ordered) ordered.push(...n.children)
  for (const n of ordered.reverse()) for (const child of n.children) n.size += child.size
  const columns = Math.min(maxColumns,Math.max(roots.length,Math.ceil(Math.sqrt(ids.length*1.7))))
  const width = pitch*columns+2*inset
  let height = 0

  function branch(n, col, span, top, indent = 0) {
    const root = n === owner || n === unassigned
    // Align cards to common vertical channels so event beams avoid all cards.
    const slot = col+Math.floor((span-1)/2)
    const lane = inset+slot*pitch
    const w = root ? 190 : card-indent
    const p = {x:root ? inset+(col+span/2)*pitch-w/2 : lane+16+indent,
      y:top,w,h:root ? 48 : 86,col:slot,lane,count:n.children.length}
    positions.set(n.id,p)
    const bottom = top+p.h
    let end = bottom
    if (!n.children.length) return bottom
    for (const group of partition(n.children,span)) {
      const stack = group.items.length>1
      const inline = span===1 && !root
      const offset = inline ? Math.min(indent+16,48) : stack ? 12 : 0
      let y = bottom+(inline ? 12 : 32)
      for (const child of group.items) {
        const branchBottom = branch(child,col,group.span,y,offset)
        end = Math.max(end,branchBottom)
        const box = positions.get(child.id)
        const x = p.x+p.w/2, center = box.x+box.w/2
        const bridge = bottom+16, middle = box.y+box.h/2
        const spine = box.x-12
        const points = inline
          ? [[Math.max(p.x+4,spine),bottom],[Math.max(p.x+4,spine),bottom+6],[spine,bottom+6],[spine,middle],[box.x,middle]]
          : stack ? [[x,bottom],[x,bridge],[spine,bridge],[spine,middle],[box.x,middle]]
          : [[x,bottom],[x,bridge],[center,bridge],[center,box.y]]
        edges.push({from:n.id,to:child.id,points})
        y = branchBottom+12
      }
      col += group.span
    }
    return end
  }
  let col = 0
  for (const group of partition(roots,columns)) {
    let top = 12
    for (const root of group.items) {
      height = Math.max(height,branch(root,col,group.span,top))
      top = height+26
    }
    col += group.span
  }
  return {positions,edges,width,height:height+12}
}
