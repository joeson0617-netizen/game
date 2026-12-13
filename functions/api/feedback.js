import {feedbackRoute,feedbackObject} from '../../online/feedback.mjs';

export function onRequest({request,env}){
  return feedbackRoute(request,env.FEEDBACK_ADMIN_KEY,clean=>{
    const rooms=env.ROOMS;
    return rooms.get(rooms.idFromName(feedbackObject)).fetch(clean);
  });
}
