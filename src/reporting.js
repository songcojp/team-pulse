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

export function reportLayout(ids, parents, maxColumns, units = []) {
  // These extra anchors are visual only. Keep real direct reports intact for edits.
  const nodes = new Map(ids.map(id => [id,{id,parent:parents.get(id),children:[],size:1,headcount:1}]))
  for (const unit of units) {
    nodes.set(unit.id,{id:unit.id,parent:unit.parent,unit,children:[],size:1,headcount:0})
    for (const id of unit.members) if (nodes.has(id)) nodes.get(id).parent = unit.id
  }
  const owner = {id:null,children:[],size:0,headcount:0}
  const unassigned = {id:undefined,children:[],size:0,headcount:0}
  for (const node of nodes.values()) {
    const {parent} = node
    const root = parent === null ? owner : nodes.get(parent) || unassigned
    root.children.push(node)
  }
  const grouped = !!units.length
  const pitch = grouped ? 220 : 246, inset = 12, card = pitch-28
  const row = grouped ? 62 : 86, gap = grouped ? 24 : 32
  const positions = new Map(), edges = []
  const roots = unassigned.children.length ? [owner,unassigned] : [owner]
  // Iterative size calculation also supports a long chain on compact screens.
  const ordered = [...roots]
  for (const n of ordered) ordered.push(...n.children)
  for (const n of ordered.reverse()) for (const child of n.children) {
    n.size += child.size
    // Managers pass their entire reporting subtree up to the enclosing group.
    n.headcount += child.headcount
  }
  const columns = Math.min(maxColumns,Math.max(roots.length,Math.ceil(Math.sqrt(nodes.size*1.7))))
  const width = pitch*columns+2*inset
  let height = 0

  function branch(n, col, span, top, indent = 0) {
    const root = n === owner || n === unassigned
    // Align cards to common vertical channels so event beams avoid all cards.
    const slot = col+Math.floor((span-1)/2)
    const lane = inset+slot*pitch
    const w = root ? 190 : card-indent
    const centered = root && !(grouped && n.children.length===1)
    const p = {x:centered ? inset+(col+span/2)*pitch-w/2 : lane+16+indent,
      y:top,w,h:root ? 48 : n.unit?.kind==='group' ? 42 : row,col:slot,lane,
      count:n.unit ? n.headcount : n.children.length,unit:n.unit}
    positions.set(n.id,p)
    const bottom = top+p.h
    let end = bottom
    if (!n.children.length) return bottom
    // A single continuing division can use the entire row below its peers.
    // Only reclaim columns when neither preceding tier has stacked siblings.
    if (n.room) {
      col = n.room.col
      span = n.room.span
    }
    if (grouped && span >= n.children.length && n.children.length>1 &&
        n.children.every(c => !c.unit && c.children.length<=1)) {
      const branches = n.children.map(c => c.children[0]).filter(c => c?.children.length)
      if (branches.length===1 && branches[0].unit) {
        branches[0].room = {col,span,below:bottom+2*(gap+row)}
      }
    }
    const base = n.room ? Math.max(bottom,n.room.below) : bottom
    for (const group of partition(n.children,span)) {
      const stack = group.items.length>1
      const inline = span===1 && !root
      const offset = inline ? Math.min(indent+16,48) : stack ? 12 : 0
      let y = base+(inline ? 12 : gap)
      for (const child of group.items) {
        const branchBottom = branch(child,col,group.span,y,offset)
        end = Math.max(end,branchBottom)
        const box = positions.get(child.id)
        const x = p.x+p.w/2, center = box.x+box.w/2
        const bridge = base+gap/2, middle = box.y+box.h/2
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
