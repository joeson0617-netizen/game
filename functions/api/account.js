import {accountRoute,accountObject} from '../../online/account.mjs';

export function onRequest({request,env}){
  return accountRoute(request,clean=>{
    const rooms=env.ROOMS;
    return rooms.get(rooms.idFromName(accountObject)).fetch(clean);
  });
}
