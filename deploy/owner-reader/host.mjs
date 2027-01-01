import {lstatSync,readFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";

export function localReaderHost(home=homedir()){
  const file=join(home,".config/attention/reader-host.json");
  const st=lstatSync(file);
  if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0)throw Error("private_config");
  const {user,host,identity}=JSON.parse(readFileSync(file,"utf8"));
  if(typeof user!=="string"||typeof host!=="string"||typeof identity!=="string"||
     user==="root"||!/^[a-z_][a-z0-9_-]{0,30}$/u.test(user)||
     !/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/u.test(host)||
     !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,120}$/u.test(identity))throw Error("invalid_config");
  return {target:user+"@"+host,identity:join(home,".ssh",identity)};
}
