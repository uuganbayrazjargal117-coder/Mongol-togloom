import { createMultiplayerSession } from './multiplayer-session.mjs';
export function createHorseMultiplayer(view, options) {
  let state=null,canAct=false,playerId=null;
  const canThrow=()=>Boolean(canAct&&state.phase==='ready'&&
    (!state.pendingQuiz||state.pendingQuiz.answered&&state.pendingQuiz.result==='correct'));
  const canAnswer=()=>Boolean(state?.pendingQuiz&&!state.pendingQuiz.answered&&
    state.pendingQuiz.playerId===playerId);
  const canEnd=()=>Boolean(state&&!state.finished&&session.canRestart());
  const session=createMultiplayerSession({
    stateEvent:'horse:state',gameType:'horse',
    sequence:s=>s.lastThrow?.sequence??0,restoreSequence:()=>0,
    animate:(s,_restoring,isNew)=>isNew&&s.phase==='animating',
    actionFields:()=>({})
  },{...view,renderControls:controls=>{
    state=controls.state;canAct=controls.canAct;playerId=controls.playerId;
    view.renderControls({...controls,canThrow:canThrow(),canEnd:canEnd()});
  }},options);
  return {
    ...session,canThrow,canEnd,
    isPlayer:id=>id===playerId,
    requestThrow:()=>canThrow()?session.request('horse:throw'):false,
    requestAnswer:(answer)=>canAnswer()
      ?session.request('horse:answer',{answer,questionId:state.pendingQuiz.questionId,turnId:state.pendingQuiz.turnId})
      :false,
    requestEnd:()=>canEnd()?session.request('horse:end'):false
  };
}
