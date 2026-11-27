// 包入口（转发到 src/index.js）。
//
// 存在理由：实验 B 验证「宿主生成客户端清单时会不会跳过 exports["."] 指向 src/ 的包」。
// src/ 是源码目录，dist/ 是这个包对外发布的产物目录；把公开入口放在 dist/ 下，
// 与同类插件（入口在 lib/ 或包根）的形状一致。
export * from '../src/index.js';
