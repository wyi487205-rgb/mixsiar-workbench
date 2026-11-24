import { doctor, findRscript } from '../server/runtime.mjs';

const executable = findRscript();
const result = await doctor({ executable });
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exitCode = 1;
