import { getCatalog, getPage, compact, isId } from '../server/coding-course.js'
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store'
}
function json(value, status=200, cache){
  return Response.json(value,{status,headers:{...headers,...(cache?{'Cache-Control':cache}:{})}})
}
export async function OPTIONS(){return new Response(null,{status:204,headers})}
export async function GET(request){
  const url=new URL(request.url)
  const route=url.searchParams.get('route')
  if(route==='catalog'||url.pathname.endsWith('/catalog')){
    try{
      const catalog=await getCatalog({force:url.searchParams.has('fresh')})
      return json(catalog,200,catalog.complete?'public, max-age=0, s-maxage=60':'public, max-age=0, s-maxage=15')
    }catch(error){console.error('[Coding Course] catalog',error.message);return json({error:'Catalog temporarily unavailable'},503)}
  }
  const id=compact(url.searchParams.get('id')||url.pathname.split('/').pop())
  if(!isId(id))return json({error:'Invalid page id'},400)
  try{
    const page=await getPage(id)
    if(!page)return json({error:'Course page not found'},404)
    return json(page,200,url.searchParams.has('fresh')?'no-store':'public, max-age=0, s-maxage=60')
  }catch(error){
    console.warn('[Coding Course] page unavailable',id,error.message)
    return json({error:'Course content temporarily unavailable'},503)
  }
}
