import {learningObject,learningRoute} from '../../online/learning-route.mjs';
export function onRequest({request,env}){
  return learningRoute(request,env,clean=>env.ROOMS.get(env.ROOMS.idFromName(learningObject)).fetch(clean));
}
