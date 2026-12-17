import {learningObject,learningRoute} from '../../online/learning-route.mjs';
import {feedbackObject} from '../../online/feedback.mjs';
export function onRequest({request,env}){
  const forward=name=>clean=>env.ROOMS.get(env.ROOMS.idFromName(name)).fetch(clean);
  return learningRoute(request,env,forward(learningObject),forward(feedbackObject));
}
