import test from 'node:test'
import assert from 'node:assert/strict'
import {snapshotCatalog, officialCatalogFromRows, publicCatalog, queryAll, isCourseTarget, TOPICS_SOURCE} from '../server/coding-course.js'
import {GET,OPTIONS} from '../api/coding-course.js'
const seed = snapshotCatalog()
const course = seed.items.find(i => i.title === '09-03 Segment Tree')
const id = '3c492ab76d40800ba2f5dd6bfd0026c1'
test('seed preserves known public rows and course domains', () => {
  assert.equal(seed.domains.length,13)
  assert.equal(seed.items.length,177)
  assert.equal(new Set(seed.items.map(i=>i.id)).size,177)
  assert.equal(seed.items.filter(i=>i.type==='lecture').length,86)
  assert.equal(seed.items.find(i=>i.title.startsWith('00-13 ')).hasContent,null)
})
test('partial public data never erases known catalog rows', async () => {
  const client={getPage:async()=>({block:{}}),getBlocks:async()=>({recordMap:{block:{}}})}
  const result=await publicCatalog(client)
  assert.equal(result.complete,false)
  assert.equal(result.items.length,seed.items.length)
  assert.ok(result.items.every(i=>i.stale))
})
test('public catalog refreshes verified rows without dropping other rows', async () => {
  const domainId='2f392ab76d408005ac26fa013d0ec233'
  const row={id:course.id,type:'page',parent_table:'collection',parent_id:TOPICS_SOURCE,properties:{title:[['Updated course']],t:[['lecture']],d:[['‣',[['p',domainId]]]]},content:['abc']}
  const client={getPage:async()=>({block:{[course.id]:{value:{value:row}}},collection:{[TOPICS_SOURCE]:{value:{schema:{title:{name:'lecture'},t:{name:'type'},d:{name:'domain'}}}}}}),getBlocks:async()=>({recordMap:{block:{}}})}
  const result=await publicCatalog(client)
  assert.equal(result.items.length,seed.items.length)
  const updated=result.items.find(i=>i.id===course.id)
  assert.equal(updated.title,'Updated course')
  assert.equal(updated.status,'not started')
  assert.equal(updated.hasContent,true)
  assert.deepEqual(updated.domains,['00 Fundamentals'])
  assert.equal(updated.stale,false)
})
test('official pagination and default properties', async () => {
  const calls=[]
  const row={id:course.id,properties:{lecture:{title:[{plain_text:'Segment Tree'}]},type:{select:{name:'lecture'}}}}
  const fetcher=async (url,init)=>{calls.push(JSON.parse(init.body));return Response.json(calls.length===1?{results:[row],has_more:true,next_cursor:'next'}:{results:[{...row,id,properties:{...row.properties,type:{select:{name:'exam'}}}}],has_more:false})}
  const rows=await queryAll(TOPICS_SOURCE,'synthetic',fetcher)
  assert.equal(calls[1].start_cursor,'next')
  const result=officialCatalogFromRows(rows,[])
  assert.equal(result.complete,true)
  assert.equal(result.items.length,1)
  assert.equal(result.items[0].mastery,'還沒上')
  assert.equal(result.items[0].hasContent,null)
})
test('only known course pages and descendants qualify', () => {
  const map={block:{[id]:{value:{id,parent_table:'block',parent_id:course.id}}}}
  assert.ok(isCourseTarget(map,id,new Set([course.id])))
  assert.equal(isCourseTarget(map,id,new Set()),false)
})
test('invalid page API and preflight', async () => {
  const response=await GET(new Request('https://example.test/api/coding-course/page/not-an-id'))
  assert.equal(response.status,400)
  assert.equal((await OPTIONS()).status,204)
})
