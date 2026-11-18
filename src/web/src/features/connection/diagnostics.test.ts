import {it,expect,vi} from 'vitest';
import {readConnectionDiagnostics,redactDiagnostics} from './diagnostics';
function pc(rows:Record<string,unknown>[]){return {connectionState:'connected',iceConnectionState:'completed',getStats:vi.fn(async()=>new Map(rows.map((row,index)=>[String(row.id??index),row])))} as unknown as RTCPeerConnection;}
it('missing_stats_fields_are_displayed_as_unknown',async()=>{
  expect(await readConnectionDiagnostics(pc([]))).toEqual({connectionState:'connected',iceState:'completed',localCandidateType:null,remoteCandidateType:null,protocol:null,rttSeconds:null,scopeViolation:false});
  const connection=pc([]);vi.mocked(connection.getStats).mockRejectedValue(new Error('closed'));expect((await readConnectionDiagnostics(connection)).rttSeconds).toBeNull();
});
it('selected_transport_pair_is_used_without_exposing_candidate_addresses',async()=>{
  const result=await readConnectionDiagnostics(pc([
    {id:'transport',type:'transport',selectedCandidatePairId:'selected'},
    {id:'wrong',type:'candidate-pair',state:'succeeded',nominated:true,localCandidateId:'relay',remoteCandidateId:'relay',currentRoundTripTime:9},
    {id:'selected',type:'candidate-pair',localCandidateId:'local',remoteCandidateId:'remote',currentRoundTripTime:.125},
    {id:'local',type:'local-candidate',candidateType:'host',protocol:'udp',address:'secret local address',port:49152},
    {id:'remote',type:'remote-candidate',candidateType:'srflx',protocol:'udp',address:'secret remote address'},
    {id:'relay',candidateType:'relay'}
  ]));expect(result).toEqual({connectionState:'connected',iceState:'completed',localCandidateType:'host',remoteCandidateType:'srflx',protocol:'udp',rttSeconds:.125,scopeViolation:false});
});
it('relay_candidate_is_flagged_as_scope_violation',async()=>{
  const result=await readConnectionDiagnostics(pc([{id:'pair',type:'candidate-pair',state:'succeeded',nominated:true,localCandidateId:'local',remoteCandidateId:'remote'},{id:'local',candidateType:'relay'},{id:'remote',candidateType:'host'}]));expect(result.scopeViolation).toBe(true);
});
it('diagnostic_export_excludes_credentials_codes_sdp_ice_and_filenames',()=>{
  expect(redactDiagnostics({rttSeconds:.1,code:'K7M4P',cookie:'secret',credential:'secret',sdp:'secret',candidate:'secret',filename:'secret.bin',fullFileSha256:'secret',sessionId:'secret',nested:{bytesReceived:100}})).toEqual({rttSeconds:.1});
  expect(redactDiagnostics({stage:'verified',bytesReceived:100,durableOffset:50,totalBytes:100,engineBufferBytes:1024,outstandingBytes:20,storageWriteMs:1,scopeViolation:false})).toEqual({stage:'verified',bytesReceived:100,durableOffset:50,totalBytes:100,engineBufferBytes:1024,outstandingBytes:20,storageWriteMs:1,scopeViolation:false});
});
it('invalid_scalars_and_getters_cannot_smuggle_sensitive_values',()=>{
  const value={connectionState:'secret-file-name',localCandidateType:'sdp',protocol:'credential',stage:'secret',rttSeconds:Infinity,bytesReceived:-1,get bytesQueued(){throw new Error('must not invoke');}};
  expect(redactDiagnostics(value)).toEqual({});expect(redactDiagnostics(null)).toEqual({});
});
