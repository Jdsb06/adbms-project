set pagination off
set confirm off
set debuginfod enabled off
set startup-with-shell off
set disable-randomization off

break where.c:6116 if pWInfo->nLevel == 3 && iLoop == 1 && pFrom->aLoop[0]->cId == '0' && pWLoop->cId == '5'
commands
silent
printf "PRUNE %c%c depth=%d mode=%s\n", pFrom->aLoop[0]->cId, pWLoop->cId, iLoop+1, zPrefixMode
printf "prefix=0x%llx self=0x%llx neighbors=0x%llx intersection=0x%llx prereq=0x%llx\n", pFrom->maskLoop, pWLoop->maskSelf, aNeighbor[pWLoop->iTab], aNeighbor[pWLoop->iTab] & pFrom->maskLoop, pWLoop->prereq
print *pFrom
print *pWLoop
bt 4
continue
end

break where.c:6276 if pWInfo->nLevel == 3 && iLoop == 1 && pFrom->aLoop[0]->cId == '0' && pWLoop->cId == '4'
commands
silent
printf "RETAIN %c%c replacing %c%c depth=%d new_cost=%d old_cost=%d\n", pFrom->aLoop[0]->cId, pWLoop->cId, pTo->aLoop[0]->cId, pTo->aLoop[1]->cId, iLoop+1, rCost, pTo->rCost
printf "prefix=0x%llx self=0x%llx neighbors=0x%llx intersection=0x%llx prereq=0x%llx\n", pFrom->maskLoop, pWLoop->maskSelf, aNeighbor[pWLoop->iTab], aNeighbor[pWLoop->iTab] & pFrom->maskLoop, pWLoop->prereq
print *pTo
continue
end
run
