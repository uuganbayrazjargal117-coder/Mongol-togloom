import { mountGameSwitch } from './game-switch-ui.mjs';
import * as THREE from 'three';
import {playShagaiSound, THROW_DURATION} from './shagai-audio.js';
import {setupHandThrow} from './hand-throw.js';
import {
 advance,hasHorseMovement,HORSE_AGE_CATEGORIES,horseTrackOptions,isValidHorseRaceSelection,
 finishTitle,foalLastPlaceAnnouncement,buildHorseTrackLayout,
 HORSE_TRACK_MARKER_SCALE,horseTrackCameraFrame,horseFinishPosition,horseProgressLabel
} from './race-logic.mjs';
import { createHorseCameraController,horseCameraBounds } from './horse-camera.mjs';
import {createHorseMultiplayer} from './race-multiplayer.mjs';
import {createHorseTurnDisplay} from './horse-turn-display.mjs';
import {HORSE_PROVERBS,quizRequired} from './race-proverbs.mjs';
const $=id=>document.getElementById(id);
const palette=['#ef3836','#f3d029','#3d8dde','#eb97b2','#318439','#191e58','#e45433','#58c5c8','#25a8df','#68261d','#f2b653','#a2a9dc'];
const names=['Морь','Тэмээ','Хонь','Ямаа'];
// The two narrow sides are horse/camel; broad sides are sheep/goat.
const sideAngles=[Math.PI/2,-Math.PI/2,0,Math.PI];
let boneSurface,geometry,board,tray,trackCamera,trackCameraBounds=null,lastCameraFrame=0,racers=[],bones=[],track=new THREE.Group(),trackPath=[],horseCategory=null,current=0,localActingIndex=null,length=18,ranking=[],busy=false,active=false,throwMotion=null,moveMotion=null,turnMotion=null,localAnimation=null,localRun=0,localEndReason=null;
let localThrowsSinceLastQuiz=[],localQuiz=null,localQuizHistory=[],localQuizFeedbackTimer=null,localQuizSubmitted=false;
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
const multiplayerMode=new URLSearchParams(location.search).get('lan')==='1';
if(multiplayerMode)document.body?.classList?.add('lan-mode');
let multiplayer=null,raceReady=false,networkBoardGame=null;
const networkTurnDisplay=createHorseTurnDisplay();
let latestNetworkControls=null;

function showNetworkFaces(faces){
 $('face-labels').replaceChildren(...faces.map(f=>{
  const label=document.createElement('span');label.textContent=names[f];
  if(f===0)label.style.color='#8a1726';return label;
 }));
}
function renderGameOver({players,ranking,trackLength,endReason,horseCategory}){
 const places=new Map(ranking.map((id,index)=>[String(id),index]));
 const standings=[...players].sort((a,b)=>{
  const placeA=places.get(String(a.id)),placeB=places.get(String(b.id));
  if(placeA!==undefined||placeB!==undefined)return (placeA??Infinity)-(placeB??Infinity);
  return b.position-a.position||a.seat-b.seat;
 });
 $('game-over-title').textContent=endReason==='finish'?'Уралдаан дууслаа':endReason==='ended-early'?'Уралдаан эрт дууслаа':'Тоглоом дууслаа';
 const winner=endReason==='finish'?standings.find(player=>places.has(String(player.id))):null;
 $('game-over-message').textContent=endReason==='finish'
  ?`${finishTitle(1)}: ${winner?.name??'—'}`
  :endReason==='ended-early'?'Барианд хүрсэн морь байхгүй. Одоогийн байрлалыг харуулав.':'Тоглоомыг дуусгаж, одоогийн байрлалыг хадгаллаа.';
 $('game-over-standings').replaceChildren(...standings.map(player=>{
  const row=document.createElement('div');row.className='game-over-standing';
  const name=document.createElement('span');name.textContent=player.name;
  const place=places.get(String(player.id));
  const position=document.createElement('strong');position.textContent=place!==undefined?`${finishTitle(place+1)} · Барианд`:horseProgressLabel(player.position,trackLength,player.finished);
  row.append(name,position);return row;
 }));
 const lastPlaceMessage=foalLastPlaceAnnouncement(horseCategory,ranking,players.length,endReason==='finish');
 $('game-over-special').hidden=!lastPlaceMessage;
 $('game-over-special').textContent=lastPlaceMessage||'';
 const lastFinisher=lastPlaceMessage?players.find(player=>String(player.id)===String(ranking.at(-1))):null;
 $('game-over-special-player').hidden=!lastFinisher;
 $('game-over-special-player').textContent=lastFinisher?`Баян ходоод: ${lastFinisher.name}`:'';
 $('play-again').disabled=multiplayerMode&&!multiplayer?.canRestart();
 $('game-over').hidden=false;
}
function showLocalGameOver(){
 renderGameOver({
  players:racers.map((r,i)=>({id:String(i),name:`Тоглогч ${i+1}`,position:r.position,seat:i})),
  ranking:ranking.map(String),trackLength:length,endReason:localEndReason,horseCategory
 });
}
function endLocalGame(){
 if(!active)return;
 if(typeof clearTimeout==='function'){clearTimeout(localQuizFeedbackTimer);localQuizFeedbackTimer=null;}
 if($('proverb-question').open)$('proverb-question').close();
 localQuiz=null;localQuizSubmitted=false;
 active=false;localEndReason=ranking.length===0?'ended-early':'ended-by-player';localRun++;
 localAnimation?.abort();localAnimation=null;cancelRaceAnimations();
 $('throw').disabled=true;$('end-game').hidden=true;$('new-game').disabled=false;
 update();showLocalGameOver();
}
function networkTurnPlayerId(state){
 const movingHorse=moveMotion?.horse??turnMotion?.horse;
 const movingIndex=movingHorse?racers.indexOf(movingHorse):-1;
 if(movingIndex>=0)return state.players[movingIndex]?.id;
 // The authoritative snapshot is rendered before the serialized animation
 // drain starts. During that gap currentPlayerId can already name the next
 // player, so use the thrower's ID carried by the animating snapshot.
 if(state?.phase==='animating'&&state.lastThrow?.playerId)return state.lastThrow.playerId;
 return networkTurnDisplay.playerId(state);
}
function renderNetworkControls(controls){
 const {state,playerId,canThrow,canRestart=false,canEnd=false,canSwitch=false}=controls;
 latestNetworkControls=controls;
 $('throw').disabled=!canThrow;
 $('end-game').hidden=!state||state.hostId!==playerId||state.finished;
 $('end-game').disabled=!canEnd;
 if(state){$('switch-game').hidden=state.hostId!==playerId;$('switch-game').disabled=!canSwitch;}
 $('new-game').disabled=!canRestart;
 if(state)$('new-game').hidden=state.hostId!==playerId;
 if(!raceReady||!state)return;
 $('winner-announcement').hidden=!state.ranking.length;
 $('winner-announcement').textContent=state.ranking.length
  ?`${finishTitle(1)}: ${state.players.find(p=>p.id===state.ranking[0])?.name??'—'}`:'';
 const turnPlayerId=networkTurnPlayerId(state);
 const currentPlayer=state.players.find(p=>p.id===turnPlayerId);
 const animationActive=networkTurnDisplay.isAnimating(state);
 $('turn').textContent=state.finished&&!animationActive?'Уралдаан дууслаа':currentPlayer?`${currentPlayer.name} · ${currentPlayer.seat+1}-р суудал`:'Тоглогчдыг дахин холбогдохыг хүлээж байна';
 $('race-scores').replaceChildren(...state.players.map(p=>{
  const row=document.createElement('div');row.className='race-score'+(p.id===turnPlayerId&&(!state.finished||animationActive)?' active':'');
  const label=document.createElement('span');label.className='player-name';
  const dot=document.createElement('i');dot.className='swatch';dot.style.background=palette[state.players.indexOf(p)];
  label.append(dot,document.createTextNode(`${p.name} · ${p.seat+1}-р суудал${p.id===playerId?' · Та':''}${p.id===state.hostId?' · Эзэн':''}${p.connected?'':' · Холболт тасарсан'}`));
  const score=document.createElement('strong');const rank=state.ranking.indexOf(p.id);
  score.textContent=rank>=0?finishTitle(rank+1):horseProgressLabel(p.position,state.trackLength,p.finished);
  row.append(label,score);return row;
 }));
 racers.forEach((r,i)=>{r.outline.visible=(!state.finished||animationActive)&&state.players[i]?.id===turnPlayerId;});
}
async function applyHorseState(state,{animate,signal}){
 if(signal?.aborted)return;
 const reset=networkBoardGame!==state.id;
 length=state.trackLength;
 horseCategory=state.horseCategory;
 $('horse-category').value=horseCategory;
 populateRaceDistances(horseCategory,length);
 if(networkBoardGame===null||racers.length!==state.players.length||Number($('track-length').value)!==length||trackPath.length!==length+2){
  makeBoard(state.players.length,state.players.map(p=>p.seat+1));
 }
 networkBoardGame=state.id;
 if(reset){busy=false;bones.forEach((m,i)=>{m.position.set((1.5-i)*1.28,.5,0);m.rotation.set(0,0,sideAngles[i]);});showNetworkFaces([0,1,2,3]);}
 $('race-setup').hidden=true;$('track-length').disabled=true;$('horse-category').disabled=true;$('race-players').disabled=true;$('begin').disabled=true;
 $('track-label').textContent=trackDescription(horseCategory,length);
 active=!state.finished;current=state.players.findIndex(p=>p.id===state.currentPlayerId);
 ranking=state.ranking.map(id=>state.players.findIndex(p=>p.id===id));
 const last=state.lastThrow;
 state.players.forEach((p,i)=>{
  racers[i].position=p.position;racers[i].finished=p.finished;
  racers[i].hasThrown=p.hasThrown;racers[i].facingForward=p.facingForward;
  const startPosition=animate&&last?.playerId===p.id?last.fromPosition:p.position;
  const startPoint=trackPoint(startPosition,racers[i].lane);
  racers[i].mesh.position.x=startPoint.x;racers[i].mesh.position.z=startPoint.z;
  racers[i].mesh.rotation.y=facingRotation(startPosition,animate&&last?.playerId===p.id&&last.turnedForward?false:p.facingForward);
 });
  if(reset){const followed=racers[current]?.mesh.position??racers[0]?.mesh.position;if(followed)trackCamera.focusOn(followed);}
 if(animate&&last){
  networkTurnDisplay.begin(state);
  if(latestNetworkControls)renderNetworkControls(latestNetworkControls);
  busy=true;$('result').textContent='Дөрвөн шагай хаяж байна…';
  $('face-labels').replaceChildren(...names.map(()=>{const el=document.createElement('span');el.textContent='…';return el;}));
  // Audio decoding never delays the network animation or holds up the server turn.
  void playShagaiSound();
  await animateThrow(last.faces);if(signal?.aborted)return;showNetworkFaces(last.faces);
  const actor=state.players.findIndex(p=>p.id===last.playerId);
  await animateHorse(racers[actor],last,signal);if(signal?.aborted)return;busy=false;
 }else if(state.faces.length){
  showNetworkFaces(state.faces);
  bones.forEach((m,i)=>{m.rotation.set(0,0,sideAngles[state.faces[i]]);});
 }
 state.players.forEach((p,i)=>{const position=trackPoint(p.position,racers[i].lane);racers[i].mesh.position.x=position.x;racers[i].mesh.position.z=position.z;racers[i].mesh.position.y=.43;});
 update();
 const actor=last&&state.players.find(p=>p.id===last.playerId);
 $('result').textContent=state.finished
  ? 'Эцсийн байр: '+state.ranking.map((id,i)=>`${finishTitle(i+1)} — ${state.players.find(p=>p.id===id).name}`).join(' · ')
  :last?`${actor.name}: ${last.different?'Дөрвөн бэрх!':last.horses+' морь'} · +${last.steps} · ${horseProgressLabel(last.position,length,last.position>=(state.finishPosition??horseFinishPosition(length)))}`
  : `Тоглогч ${state.players.find(p=>p.id===state.currentPlayerId)?.name??''} дөрвөн шагай хаяхыг хүлээж байна.`;
 if(state.finished)renderGameOver({players:state.players,ranking:state.ranking,trackLength:state.trackLength,endReason:state.endReason,horseCategory:state.horseCategory});
 else $('game-over').hidden=true;
  synchronizeQuizModal(state);
 if(animate&&last){
  networkTurnDisplay.finish(state.id,last.sequence);
  if(latestNetworkControls)renderNetworkControls(latestNetworkControls);
 }
}
function surface(id){
 const host=$(id),scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-10,10,6,-6,.1,100);
 camera.up.set(0,0,-1);camera.position.set(0,30,0);camera.lookAt(0,0,0);
 const renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,1.7));renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.15;renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;host.append(renderer.domElement);
 scene.add(new THREE.HemisphereLight(0xfff5e7,0x6d6254,.75));
 const key=new THREE.DirectionalLight(0xfff1da,3.6);key.position.set(-9,15,-6);key.castShadow=true;key.shadow.mapSize.set(2048,2048);Object.assign(key.shadow.camera,{left:-16,right:16,top:16,bottom:-16,near:1,far:60});key.shadow.bias=-.0005;key.shadow.normalBias=.025;scene.add(key);
 const fill=new THREE.DirectionalLight(0xdceaff,.35);fill.position.set(8,10,5);scene.add(fill);
 const ground=new THREE.Mesh(new THREE.PlaneGeometry(120,80),new THREE.ShadowMaterial({opacity:.23}));ground.rotation.x=-Math.PI/2;ground.position.y=.03;ground.receiveShadow=true;scene.add(ground);
 return {host,scene,camera,renderer};
}
function fit(view,width,height,centerX=0,centerZ=0){const ratio=view.host.clientWidth/view.host.clientHeight;const w=Math.max(width,height*ratio),h=w/ratio;Object.assign(view.camera,{left:-w/2,right:w/2,top:h/2,bottom:-h/2});view.camera.position.set(centerX,30,centerZ);view.camera.lookAt(centerX,0,centerZ);view.camera.updateProjectionMatrix();view.renderer.setSize(view.host.clientWidth,view.host.clientHeight);}
function frameBoard(){
 const {width,height}=horseTrackCameraFrame(board.host.clientWidth/board.host.clientHeight);
 Object.assign(board.camera,{left:-width/2,right:width/2,top:height/2,bottom:-height/2});
 const cameraState=trackCamera?.getState();
 if(cameraState)board.camera.zoom=cameraState.zoom;
 board.camera.position.set(cameraState?.focus.x??0,30,cameraState?.focus.z??0);board.camera.lookAt(cameraState?.focus.x??0,0,cameraState?.focus.z??0);
 board.camera.updateProjectionMatrix();board.renderer.setSize(board.host.clientWidth,board.host.clientHeight);
}
function resize(){
 if(!board)return;
 frameBoard();fit(tray,5.5,2.2);
}
function followCurrentHorse(now){
 if(!trackCamera)return;
 const delta=lastCameraFrame?now-lastCameraFrame:16;lastCameraFrame=now;
 const followed=racers[current]?.mesh.position;
 const cameraState=trackCamera.updateFollow(followed,delta,now);
 board.camera.zoom=cameraState.zoom;
 board.camera.position.set(cameraState.focus.x,30,cameraState.focus.z);
 board.camera.lookAt(cameraState.focus.x,0,cameraState.focus.z);
}
function bone(color,scale=1){const mesh=new THREE.Mesh(geometry,new THREE.MeshPhysicalMaterial({color,vertexColors:true,map:boneSurface.color,bumpMap:boneSurface.bump,bumpScale:.007,roughness:.5,metalness:0,clearcoat:.13,clearcoatRoughness:.42}));mesh.castShadow=true;mesh.receiveShadow=true;mesh.scale.setScalar(scale);return mesh;}
function textSprite(text,color='#503528'){const c=document.createElement('canvas');c.width=256;c.height=96;const cx=c.getContext('2d');cx.font='bold 44px sans-serif';cx.textAlign='center';cx.fillStyle=color;cx.fillText(text,128,62);const texture=new THREE.CanvasTexture(c),m=new THREE.SpriteMaterial({map:texture,transparent:true,toneMapped:false});const s=new THREE.Sprite(m);s.scale.set(1.45,.55,1);return s;}
function clearTrack(){track.traverse(o=>{if(o.geometry&&o.geometry!==geometry)o.geometry.dispose();if(o.material){if(o.material.map && o.material.map!==boneSurface.color)o.material.map.dispose();o.material.dispose();}});track.clear();}
function trackPoint(position,lane=0){
 const bounded=Math.max(0,Math.min(horseFinishPosition(length),position)),index=Math.min(length,Math.floor(bounded)),fraction=bounded-index;
 const a=trackPath[index],b=trackPath[index+1],dx=b.x-a.x,dz=b.z-a.z;
 const size=Math.hypot(dx,dz)||1,nx=-dz/size,nz=dx/size;
 return new THREE.Vector3(a.x+dx*fraction+nx*lane,0,a.z+dz*fraction+nz*lane);
}
function trackHeading(position){
 const bounded=Math.max(0,Math.min(horseFinishPosition(length),position)),index=Math.min(length,Math.floor(bounded));
 const a=trackPath[index],b=trackPath[index+1];
 return Math.atan2(b.z-a.z,b.x-a.x);
}
function facingRotation(position,forward){return Math.PI/2-trackHeading(position)+(forward?0:Math.PI);}
function populateRaceDistances(categoryId,selectedLength){
 const select=$('track-length');
 select.replaceChildren(new Option('Замын зайг сонгоно уу',''));
 for(const option of horseTrackOptions(categoryId))select.add(new Option(`${option.kilometers} км · ${option.trackLength} шагай`,String(option.trackLength)));
 select.value=selectedLength==null?'':String(selectedLength);
}
function trackDescription(categoryId,trackLength){
 const category=HORSE_AGE_CATEGORIES.find(item=>item.id===categoryId);
 return `${category?.name??'Морь'} · ${trackLength/2} км · ${trackLength} шагай`;
}
function makeBoard(n,seats){
 clearTrack();const layout=buildHorseTrackLayout(length);trackPath=layout.path;
 racers=Array.from({length:n},(_,i)=>({position:0,finished:false,hasThrown:false,facingForward:false,color:palette[i],lane:(i%2===0?-1:1)*(.60+Math.floor(i/2)*.62)}));
 const laneExtent=Math.max(.65,...racers.map(r=>Math.abs(r.lane)));
 for(const j of layout.markerPositions){
  const marker=trackPoint(j),m=bone('#286c78',HORSE_TRACK_MARKER_SCALE);m.rotation.set(0,facingRotation(j,true),sideAngles[0]);m.position.set(marker.x,.35,marker.z);track.add(m);
  if(j%3===0||j===length){const labelPoint=trackPoint(j,laneExtent+.75),s=textSprite(String(j));s.position.set(labelPoint.x,.05,labelPoint.z);track.add(s);}
 }
 racers.forEach((r,i)=>{
  const points=Array.from({length:length+2},(_,position)=>{const point=trackPoint(position,r.lane);return new THREE.Vector3(point.x,0,point.z);});
  const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:'#79543b',transparent:true,opacity:.13}));track.add(line);const group=new THREE.Group();const m=bone(r.color,1.15);m.rotation.z=sideAngles[0];group.add(m);
 const outline=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.BackSide,toneMapped:false}));outline.scale.setScalar(1.075);outline.renderOrder=1;outline.visible=false;m.add(outline);r.outline=outline;
 const halo=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.BackSide,transparent:true,opacity:.14,depthWrite:false,toneMapped:false}));halo.scale.setScalar(1.035);outline.add(halo);
 const start=trackPoint(0,r.lane),heading=trackHeading(0);group.position.set(start.x,.43,start.z);group.rotation.y=facingRotation(0,false);track.add(group);r.mesh=group;
  const label=textSprite(String(seats?.[i]??i+1),r.color);label.position.set(start.x-Math.cos(heading)*1.05,.05,start.z-Math.sin(heading)*1.05);track.add(label);
 });
 const finishPosition=layout.finishPosition,finishStart=trackPoint(finishPosition,-laneExtent-.45),finishEnd=trackPoint(finishPosition,laneExtent+.45);
 const finishCenter=trackPoint(finishPosition),finishHeading=trackHeading(finishPosition);
 const finishBar=new THREE.Mesh(new THREE.BoxGeometry(.16,.08,laneExtent*2+1),new THREE.MeshBasicMaterial({color:0x8a1726}));
 finishBar.position.set(finishCenter.x,.08,finishCenter.z);finishBar.rotation.y=-finishHeading;track.add(finishBar);
 const finishLine=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(finishStart.x,.13,finishStart.z),new THREE.Vector3(finishEnd.x,.13,finishEnd.z)]),new THREE.LineBasicMaterial({color:0xffd15c}));track.add(finishLine);
 const finishLabel=textSprite('БАРИА','#8a1726'),finishLabelPoint=trackPoint(finishPosition,laneExtent+1.15);finishLabel.position.set(finishLabelPoint.x,.05,finishLabelPoint.z);track.add(finishLabel);
 const cameraBoundsPoints=[];
 for(let i=0;i<=finishPosition;i++){
  for(const lane of [-laneExtent-1.5,laneExtent+1.5]){
   cameraBoundsPoints.push(trackPoint(i,lane));
  }
 }
 trackCameraBounds=horseCameraBounds(cameraBoundsPoints,1);
 if(!trackCamera){
  trackCamera=createHorseCameraController({
   getViewport:()=>board.renderer.domElement.getBoundingClientRect(),
   getFrame:()=>horseTrackCameraFrame(board.host.clientWidth/board.host.clientHeight),
   getBounds:()=>trackCameraBounds
  });
  trackCamera.attach(board.renderer.domElement);
 }
 const followed=racers[current]??racers[0];trackCamera.focusOn(followed.mesh.position);resize();
}
function update(){
 const turnIndex=localActingIndex??current;
 $('turn').textContent=active?`Тоглогч ${turnIndex+1}`:'Тоглоом дууслаа';
 $('winner-announcement').hidden=ranking.length===0;
 $('winner-announcement').textContent=ranking.length?`${finishTitle(1)}: Тоглогч ${ranking[0]+1}`:'';
 $('race-scores').replaceChildren(...racers.map((r,i)=>{const row=document.createElement('div');row.className='race-score'+(active&&i===turnIndex?' active':'');const name=document.createElement('span');name.className='player-name';const dot=document.createElement('i');dot.className='swatch';dot.style.background=r.color;name.append(dot,document.createTextNode(`Тоглогч ${i+1}`));const score=document.createElement('strong');score.textContent=r.finished?finishTitle(ranking.indexOf(i)+1):horseProgressLabel(r.position,length,r.finished);row.append(name,score);return row;}));
 racers.forEach((r,i)=>{r.mesh.children[0].material.emissive.setHex(0);r.outline.visible=i===turnIndex&&active;});
}
function start(){
 if(multiplayerMode||busy)return;
 const category=$('horse-category').value,selectedLength=Number($('track-length').value);
 if(!isValidHorseRaceSelection(category,selectedLength)){$('begin').disabled=true;return;}
 let n=Math.max(1,Math.min(12,Math.floor(Number($('race-players').value)||2)));$('race-players').value=n;
 horseCategory=category;length=selectedLength;ranking=[];current=0;localActingIndex=null;active=true;localRun++;localEndReason=null;
 localThrowsSinceLastQuiz=Array.from({length:n},()=>0);localQuiz=null;localQuizHistory=[];localQuizSubmitted=false;
 clearTimeout(localQuizFeedbackTimer);localQuizFeedbackTimer=null;
 if($('proverb-question').open)$('proverb-question').close();
 $('game-over').hidden=true;$('end-game').hidden=false;$('end-game').disabled=false;makeBoard(n);
 bones.forEach((m,i)=>{m.position.set((1.5-i)*1.28,.5,0);m.rotation.set(0,0,sideAngles[i]);});
 $('face-labels').replaceChildren(...names.map(name=>{const label=document.createElement('span');label.textContent=name;return label;}));
 $('track-label').textContent=trackDescription(horseCategory,length);$('race-setup').hidden=true;$('throw').disabled=false;$('result').textContent='Дөрвөн шагай хаяж уралдаарай.';update();
}
function next(){
 if(busy||!active)return;
 localActingIndex=null;
 do{current=(current+1)%racers.length;}while(racers[current].finished);
 update();
 beginLocalEligibleTurn();
}
function repeatKey(question){return question.id;}
function selectLocalQuiz(){
 const keys=new Set(localQuizHistory.map(repeatKey));
 let available=HORSE_PROVERBS.filter(q=>!keys.has(repeatKey(q)));
 if(!available.length)available=[...HORSE_PROVERBS];
 const question=available[Math.floor(Math.random()*available.length)];
 localQuizHistory.push(question);
 const choices=[...question.choices];
 for(let i=choices.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[choices[i],choices[j]]=[choices[j],choices[i]];}
 localQuiz={questionId:question.id,question:question.question,choices,correct:question.correct,completed:question.completed,turnId:localRun+':'+localThrowsSinceLastQuiz[current]+':'+Date.now(),answered:false};
 return question;
}
function closeQuizAfterFeedback(){
 clearTimeout(localQuizFeedbackTimer);
 localQuizFeedbackTimer=setTimeout(()=>{
  localQuizFeedbackTimer=null;
  if(!active||multiplayerMode)return;
  $('proverb-question').close();
  localQuiz=null;localQuizSubmitted=false;
  if(currentQuizWasIncorrect)advanceLocalAfterSkippedQuiz();
  else currentQuizWasIncorrect=false;
 },2000);
}
let currentQuizWasIncorrect=false;
function advanceLocalAfterSkippedQuiz(){
 if(!active)return;
 busy=false;
 do{current=(current+1)%racers.length;}while(racers[current].finished);
 update();
 beginLocalEligibleTurn();
}
function beginLocalEligibleTurn(){
 if(!active)return;
 if(racers[current].finished){advanceLocalAfterSkippedQuiz();return;}
 if(quizRequired(localThrowsSinceLastQuiz[current])){
  busy=true;$('throw').disabled=true;
  selectLocalQuiz();showLocalQuiz();
 }else{
  busy=false;$('throw').disabled=false;update();$('throw').focus();
 }
}
function showLocalQuiz(){
 const q=localQuiz;
 $('proverb-player').textContent=`Тоглогч ${current+1}`;
 $('proverb-turn').textContent=`Бодит шидэлт ${localThrowsSinceLastQuiz[current]}`;
 $('proverb-text').textContent=q.question;
 $('proverb-feedback').textContent='';
 $('proverb-feedback').className='';
 $('proverb-completed').hidden=true;$('proverb-completed').textContent='';
 $('proverb-choices').replaceChildren(...q.choices.map(answer=>{
  const button=document.createElement('button');button.type='button';button.className='quiz-option';button.textContent=answer;
  button.onclick=()=>submitLocalQuiz(answer,button);return button;
 }));
 if(!$('proverb-question').open)$('proverb-question').showModal();
}
function submitLocalQuiz(answer,button){
 if(!localQuiz||localQuiz.answered||localQuizSubmitted)return;
 localQuizSubmitted=true;localQuiz.answered=true;
 const correct=answer===localQuiz.correct;
 localThrowsSinceLastQuiz[current]=0;
 currentQuizWasIncorrect=!correct;
 [...$('proverb-choices').children].forEach(choice=>{
  choice.disabled=true;
  if(choice.textContent===localQuiz.correct)choice.classList.add('correct');
  if(choice===button&&!correct)choice.classList.add('incorrect');
 });
 $('proverb-feedback').textContent=correct?'Зөв хариуллаа!\nШагай шидэх эрх нээгдлээ.':'Буруу хариуллаа!\nЭнэ ээлж өнжинө.';
 $('proverb-feedback').className=correct?'quiz-feedback-correct':'quiz-feedback-incorrect';
 $('proverb-completed').hidden=false;$('proverb-completed').textContent=localQuiz.completed;
 closeQuizAfterFeedback();
 if(correct){
  busy=false;$('throw').disabled=false;localQuiz.throwUnlocked=true;
 }else{
  busy=true;$('throw').disabled=true;
 }
}
let networkQuizSubmitted=false,networkQuizTimer=null,networkQuizTurnId=null;
function synchronizeQuizModal(state){
 if(!state?.pendingQuiz||state.finished){
  clearTimeout(networkQuizTimer);networkQuizTimer=null;networkQuizTurnId=null;networkQuizSubmitted=false;
  if($('proverb-question').open)$('proverb-question').close();
  return;
 }
 const quiz=state.pendingQuiz;
 const isOwner=Boolean(multiplayer?.isPlayer?.(quiz.playerId));
 const player=state.players.find(p=>p.id===quiz.playerId);
 if(!quiz.answered){
  networkQuizSubmitted=false;
  if(networkQuizTurnId===quiz.turnId)return;
  networkQuizTurnId=quiz.turnId;
  $('proverb-player').textContent=player?.name??'Тоглогч';
  $('proverb-turn').textContent=`Бодит шидэлт ${quiz.throwsSinceLastQuiz}`;
  $('proverb-text').textContent=quiz.question;
  $('proverb-feedback').textContent=isOwner?'':'['+ (player?.name??'Тоглогч') +' зүйр цэцэн үгийн асуултад хариулж байна.]';
  $('proverb-feedback').className=isOwner?'':'quiz-feedback-incorrect';
  $('proverb-completed').hidden=true;
  $('proverb-choices').replaceChildren(...quiz.choices.map(answer=>{
   const button=document.createElement('button');button.type='button';button.className='quiz-option';button.textContent=answer;
   button.disabled=!isOwner;
   button.onclick=()=>{
    if(networkQuizSubmitted||!isOwner)return;
    networkQuizSubmitted=true;
    [...$('proverb-choices').children].forEach(choice=>choice.disabled=true);
    multiplayer.requestAnswer(answer);
   };
   return button;
  }));
  if(!$('proverb-question').open)$('proverb-question').showModal();
  return;
 }
 if(networkQuizTurnId!==quiz.turnId)return;
 [...$('proverb-choices').children].forEach(choice=>{
  choice.disabled=true;
  if(choice.textContent===quiz.correctAnswer)choice.classList.add('correct');
  if(choice.textContent===quiz.selectedAnswer&&quiz.result==='incorrect')choice.classList.add('incorrect');
 });
 $('proverb-feedback').textContent=quiz.result==='correct'
  ?'Зөв хариуллаа!\nШагай шидэх эрх нээгдлээ.'
  :'Буруу хариуллаа!\nЭнэ ээлж өнжинө.';
 $('proverb-feedback').className=quiz.result==='correct'?'quiz-feedback-correct':'quiz-feedback-incorrect';
 $('proverb-completed').hidden=false;$('proverb-completed').textContent=quiz.completed;
 clearTimeout(networkQuizTimer);
 networkQuizTimer=setTimeout(()=>{
  networkQuizTimer=null;
  if($('proverb-question').open)$('proverb-question').close();
  networkQuizSubmitted=false;
 },2000);
}
function animateThrow(faces){return new Promise(resolve=>{throwMotion={start:performance.now(),duration:THROW_DURATION,faces,resolve};});}
function animateTurn(horse,position){return new Promise(resolve=>{turnMotion={start:performance.now(),duration:reduced?150:700,horse,from:facingRotation(position,false),to:facingRotation(position,true),resolve};});}
async function animateHorse(horse,target,signal){
 const fromPosition=target.fromPosition??horse.position;
 if(target.turnedForward)await animateTurn(horse,fromPosition);
 if(signal?.aborted||!hasHorseMovement(fromPosition,target.position))return;
 return new Promise(resolve=>{moveMotion={start:performance.now(),duration:reduced?150:800,horse,from:trackPoint(fromPosition,horse.lane),to:trackPoint(target.position,horse.lane),fromPosition,toPosition:target.position,resolve};});
}
function cancelRaceAnimations(){const oldThrow=throwMotion,oldMove=moveMotion,oldTurn=turnMotion;throwMotion=null;moveMotion=null;turnMotion=null;oldThrow?.resolve();oldMove?.resolve();oldTurn?.resolve();networkTurnDisplay.cancel();localActingIndex=null;busy=false;}
async function roll(){
 if(multiplayerMode){multiplayer?.requestThrow();return;}
 if(!active||busy||localQuiz&&!localQuiz.throwUnlocked)return;
 const actingIndex=current;localActingIndex=actingIndex;
 if(localQuiz?.throwUnlocked)localQuiz=null;
 const generation=localRun,animation=new AbortController();localAnimation=animation;
 busy=true;$('throw').disabled=true;$('new-game').disabled=true;$('result').textContent='Дөрвөн шагай хаяж байна…';
 $('face-labels').replaceChildren(...names.map(()=>{const label=document.createElement('span');label.textContent='…';return label;}));
 try{
  const faces=Array.from({length:4},()=>Math.floor(Math.random()*4));
  await playShagaiSound();
  if(animation.signal.aborted||generation!==localRun)return;
  await animateThrow(faces);
  if(animation.signal.aborted||generation!==localRun)return;
  $('face-labels').replaceChildren(...faces.map(f=>{const label=document.createElement('span');label.textContent=names[f];if(f===0)label.style.color='#8a1726';return label;}));
  const racer=racers[actingIndex],result=advance(racer,faces,length);
  await animateHorse(racer,result,animation.signal);
  if(animation.signal.aborted||generation!==localRun)return;
  racer.position=result.position;racer.hasThrown=true;racer.facingForward=result.facingForward;
  localThrowsSinceLastQuiz[actingIndex]++;
  let message=`Тоглогч ${actingIndex+1}: `+(result.different?'Дөрвөн бэрх! 4 алхам.':result.firstThrow?`${result.horses} морь · эхний хаялт.`:`${result.horses} морь буулаа.`);
  if(result.position===length)message+=' Сүүлийн шагайд хүрлээ. Бариа нэг алхмын цаана.';
  else if(result.position<length&&result.steps===0)message+=' Байрандаа үлдэнэ.';
  else if(result.position<length)message+=` ${horseProgressLabel(result.position,length)}.`;
  if(racer.position>=result.finishPosition){racer.finished=true;ranking.push(actingIndex);message=`Тоглогч ${actingIndex+1} ${finishTitle(ranking.length)}-д барианд орлоо!`;}
  if(ranking.length===racers.length){active=false;localEndReason='finish';$('end-game').hidden=true;message+=` Тоглоом дууслаа. ${finishTitle(1)}: Тоглогч ${ranking[0]+1}.`;localActingIndex=null;}
  $('result').textContent=message;update();
  if(localEndReason==='finish')showLocalGameOver();else if(active){busy=false;next();}
 }finally{
  if(localAnimation===animation)localAnimation=null;
  if(generation===localRun){localActingIndex=null;busy=false;$('new-game').disabled=false;$('throw').disabled=!active;}
 }
}
$('begin').onclick=start;$('throw').onclick=roll;$('new-game').onclick=()=>{if(multiplayerMode){multiplayer?.requestRestart();return;}if(!busy)$('race-setup').hidden=false;};
$('end-game').onclick=()=>{if(multiplayerMode?multiplayer?.canEnd():active)$('end-game-confirmation').showModal();};
$('cancel-end-game').onclick=()=>$('end-game-confirmation').close();
$('confirm-end-game').onclick=()=>{$('end-game-confirmation').close();if(multiplayerMode)multiplayer?.requestEnd();else endLocalGame();};
$('play-again').onclick=()=>{if(multiplayerMode){multiplayer?.requestRestart();return;}$('game-over').hidden=true;$('race-setup').hidden=false;};
$('horse-category').addEventListener('change',()=>{
 const category=$('horse-category').value;
 populateRaceDistances(category,null);$('track-length').disabled=!category;
 $('begin').disabled=true;
});
$('track-length').addEventListener('change',()=>{
 $('begin').disabled=!raceReady||!isValidHorseRaceSelection($('horse-category').value,Number($('track-length').value));
});
$('rules').onclick=()=>$('race-help').showModal();$('close-help').onclick=()=>$('race-help').close();
function makeBoneSurface(){
  const size=128,color=new Uint8Array(size*size*4),bump=new Uint8Array(size*size*4);
  let seed=108;const random=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/4294967296;};
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=(y*size+x)*4,grain=random(),shade=245+Math.round(5*Math.sin(x*.14)*Math.sin(y*.11)+grain*5);
    color.set([shade,shade-2,shade-6,255],i);
    const pore=grain<.025?65:118+Math.round(grain*35);bump.set([pore,pore,pore,255],i);
  }
  const texture=bytes=>{const t=new THREE.DataTexture(bytes,size,size);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.generateMipmaps=true;t.needsUpdate=true;return t;};
  const surface=texture(color);surface.colorSpace=THREE.SRGBColorSpace;
  return {color:surface,bump:texture(bump)};
}

async function init(){try{const response=await fetch('./race-bone.json');if(!response.ok)throw Error('Шагайн загвар олдсонгүй');const data=await response.json();geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(data.vertices,3));geometry.setIndex(data.faces);geometry.computeVertexNormals();geometry.setAttribute('color',new THREE.Float32BufferAttribute(data.colors,3));const uv=[];for(let i=0;i<data.vertices.length;i+=3)uv.push((data.vertices[i]+.281)/.561,(data.vertices[i+2]+.44)/.88);geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));boneSurface=makeBoneSurface();board=surface('race-scene');tray=surface('throw-scene');tray.camera.up.set(0,0,1);tray.camera.lookAt(0,0,0);board.scene.add(track);for(let i=0;i<4;i++){const m=bone('#f4e4c7',1.45);m.position.set((1.5-i)*1.28,.5,0);m.rotation.z=sideAngles[i];tray.scene.add(m);bones.push(m);}makeBoard(2);$('loading').remove();$('begin').disabled=true;$('begin').textContent='Уралдаж эхлэх';$('result').textContent='Насны ангилал, замын зайгаа сонгоорой.';new ResizeObserver(resize).observe(board.host);new ResizeObserver(resize).observe(tray.host);
 function frame(now){if(throwMotion){const a=throwMotion,t=Math.min(1,(now-a.start)/a.duration),ease=1-Math.pow(1-t,3);bones.forEach((m,i)=>{m.position.x=(1.5-i)*1.28+Math.sin(t*Math.PI*4+i)*.18*(1-t);m.position.z=Math.sin(t*Math.PI*3+i)*.45*(1-t);const flight=.64;const bounce=t<flight?Math.sin(t/flight*Math.PI)*1.5:Math.abs(Math.sin((t-flight)/(1-flight)*Math.PI*3))*.38*(1-t)/(1-flight);m.position.y=.5+(reduced?0:bounce);m.rotation.set(reduced?0:(1-ease)*(Math.PI*4+i),0,sideAngles[a.faces[i]]+(reduced?0:(1-ease)*Math.PI*6));});if(t===1){throwMotion=null;a.resolve();}}
 if(turnMotion){const a=turnMotion,t=Math.min(1,(now-a.start)/a.duration),e=t*t*(3-2*t);a.horse.mesh.rotation.y=a.from+(a.to-a.from)*e;if(t===1){turnMotion=null;a.resolve();}}
 if(moveMotion){
  const a=moveMotion,t=Math.min(1,(now-a.start)/a.duration),e=t*t*(3-2*t),point=a.from.clone().lerp(a.to,e);
  a.horse.mesh.position.x=point.x;a.horse.mesh.position.z=point.z;a.horse.mesh.position.y=.43+(reduced?0:Math.sin(t*Math.PI)*.5);
  a.horse.mesh.rotation.y=facingRotation(a.fromPosition+(a.toPosition-a.fromPosition)*e,true);
  if(t===1){moveMotion=null;a.resolve();}
 }
 followCurrentHorse(now);board.renderer.render(board.scene,board.camera);tray.renderer.render(tray.scene,tray.camera);requestAnimationFrame(frame);}requestAnimationFrame(frame);return true;
 }catch(e){console.error(e);$('loading').textContent='3D дүрслэл ачаалсангүй. Хуудсыг дахин нээнэ үү.';$('begin').textContent='Ачаалж чадсангүй';}}
if(multiplayerMode){
 $('race-setup').hidden=true;$('new-game').disabled=true;
 $('result').textContent='Холбогдож байна…';
 if(typeof io==='function'){multiplayer=createHorseMultiplayer({applyState:applyHorseState,renderControls:renderNetworkControls,cancelAnimations:cancelRaceAnimations,onStatus:text=>{$('result').textContent=text;}});mountGameSwitch(multiplayer);}
 else $('result').textContent='Серверт холбогдох боломжгүй байна. Олон төхөөрөмжийн өрөөнөөс уралдаанаа нээнэ үү.';
}
setupHandThrow({noun:'шагай',canThrow:()=>multiplayerMode?Boolean(multiplayer?.canThrow()):active&&!busy&&$('race-setup').hidden,throwDice:roll});
$('proverb-question').addEventListener('cancel',event=>event.preventDefault());
init().then(loaded=>{if(loaded){raceReady=true;$('begin').disabled=!isValidHorseRaceSelection($('horse-category').value,Number($('track-length').value));multiplayer?.ready();}});
