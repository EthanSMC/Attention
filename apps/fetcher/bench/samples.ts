// Only public test URLs and short landmarks. Keep templates from a site in
// the same split. The reader never receives labels, site names or split IDs.
export type Split = "development" | "holdout" | "chinese";

export interface Sample {
  id: string;
  split: Split;
  url: string;
  required: string[];
  noise: string[];
}

function site(
  split: Split,
  prefix: string,
  noise: string[],
  rows: [string, string[], string[]?][],
): Sample[] {
  return rows.map(([path, required, extra = []]) => {
    const url = new URL(path, prefix);
    return { id: url.host + url.pathname, split, url: url.href, required, noise: [...noise, ...extra] };
  });
}

export const samples: Sample[] = [
  // Section headings chosen before comparing the two selections. Presence is
  // a coverage signal, not proof that a whole chapter made it into an excerpt.
  ...site("chinese", "https://docs.python.org/zh-cn/3/tutorial/", ["快速搜索"], [
    ["controlflow.html", ["if 语句", "range() 函数", "函数定义详解", "解包实参列表", "编码风格"]],
    ["classes.html", ["名称和对象", "类定义语法", "类和实例变量", "私有变量", "生成器表达式"]],
    ["datastructures.html", ["列表详解", "列表推导式", "元组和序列", "循环的技巧", "序列和其他类型的比较"]],
  ]),
  ...site("chinese", "https://kubernetes.io/zh-cn/docs/concepts/", ["此页是否对你有帮助"], [
    ["services-networking/service/", ["云原生服务发现", "端口定义", "type: ExternalName", "流量策略", "会话的黏性"]],
    ["configuration/manage-resources-containers/", ["请求和限制", "内存巨页", "调整容器资源", "扩展资源", "问题诊断"]],
    ["scheduling-eviction/assign-pod-node/", ["节点标签", "nodeSelector", "Pod 间亲和性与反亲和性", "nodeName", "Pod 拓扑分布约束"]],
  ]),
  ...site("chinese", "https://zh.wikipedia.org/zh-cn/", ["创建账号", "移动到侧栏"], [
    ["黄河", ["河道变迁", "水灾", "水土流失", "水利枢纽", "人工设施"]],
    ["长城", ["春秋战国时期", "明长城", "建筑材料与构筑方法", "军政意义", "文化意义"]],
  ]),
  ...site("chinese", "https://www.gov.cn/", ["网站地图", "网页纠错"], [
    ["zhengce/2021-10/08/content_5641289.htm", ["人与自然和谐共生", "优化就地保护体系", "完善政策法规", "倡导全民行动", "增进国际交流合作"]],
    ["zhengce/2021-10/27/content_5646697.htm", ["共同体意识", "温室气体排放控制", "产业低碳化", "全球气候治理", "应对气候变化中国倡议"]],
    ["xinwen/2021-03/13/content_5592681.htm", ["发展环境", "加强水利基础设施建设", "增强农业综合生产能力", "深入开展污染防治行动", "加强规划实施监测评估"]],
  ]),
  ...site("development", "https://www.python.org/", ["enable JavaScript", "Skip to content"], [
    ["about/", ["Getting Started", "Friendly & Easy to Learn", "Applications", "Open-source",
      "Python can be easy", "The community hosts", "The Python Package Index", "OSI-approved"],
    ["Latest News", "Upcoming Events"]],
    ["about/gettingstarted/", ["Installing Python", "Learning", "Frequently Asked Questions"]],
    ["about/apps/", ["Web and Internet Development", "Scientific and Numeric", "Desktop GUIs"]],
    ["psf/mission/", ["Python Software Foundation", "mission", "open source"]],
    ["community/", ["Community Survey", "Python Weekly", "Python Discord"]],
  ]),
  ...site("development", "https://developer.mozilla.org/en-US/docs/Web/", ["Skip to search", "MDN Plus"], [
    ["API/Fetch_API/Using_Fetch", ["Making a request", "Setting the method", "const response = await fetch",
      'method: "POST"', "new URLSearchParams"]],
    ["API/Document_Object_Model/Introduction", ["Document Object Model", "document", "nodes"]],
    ["JavaScript/Reference/Global_Objects/Array/map", ["map(callbackFn)", "Parameters", "Return value"]],
    ["JavaScript/Guide/Using_promises", ["successCallback", "Chaining", "Error handling"]],
    ["API/URLSearchParams", ["Instance methods", "URLSearchParams", "window.location"]],
  ]),
  ...site("development", "https://go.dev/doc/tutorial/", ["Skip to Main Content", "Why Go"], [
    ["getting-started", ["Prerequisites", "Write some code", "func main()"]],
    ["create-module", ["go mod init", "package greetings", "func Hello"]],
    ["call-module-code", ["mkdir hello", "package main", "greetings.Hello"]],
    ["handle-errors", ["package greetings", "errors.New", "log.Fatal"]],
    ["add-a-test", ["package greetings", "testing.T", "go test"]],
  ]),
  ...site("development", "https://cn.vuejs.org/guide/", ["跳转到内容", "本页目录"], [
    ["introduction.html", ["声明式渲染", "渐进式框架", "单文件组件"]],
    ["quick-start.html", ["npm create vue@latest", "通过 CDN 使用 Vue", "全局构建"]],
    ["essentials/reactivity-fundamentals.html", ["ref()", "响应式状态", "DOM 更新"]],
    ["essentials/computed.html", ["基础示例", "computed", "可写计算属性"]],
    ["essentials/conditional.html", ["v-if", "v-else-if", "v-show"]],
  ]),
  ...site("development", "https://docs.djangoproject.com/en/5.2/topics/", ["Skip to main content", "Back to Top"], [
    ["db/models/", ["Quick example", "models.Model", "Field types"]],
    ["db/queries/", ["Creating objects", "save()", "Retrieving objects"]],
    ["http/urls/", ["How Django processes a request", "urlpatterns", "Path converters"]],
    ["http/views/", ["A simple view", "HttpResponse", "Returning errors"]],
    ["forms/", ["HTML forms", "GET and POST", "forms.Form"]],
  ]),
  ...site("holdout", "https://www.w3.org/WAI/", ["Skip to content", "Change Text Size"], [
    ["fundamentals/accessibility-intro/", ["What is Web Accessibility", "disabilities", "Making the Web Accessible"]],
    ["fundamentals/components/", ["How the Components Relate", "Interdependencies", "Implementation Cycle"]],
    ["tips/developing/", ["Associate a label", "alternative text", "Identify page language"]],
    ["tips/writing/", ["page titles", "Make link text meaningful", "text alternatives"]],
    ["tips/designing/", ["sufficient contrast", "interactive elements", "consistent navigation"]],
  ]),
  ...site("holdout", "https://doc.rust-lang.org/book/", ["Toggle navigation", "Change theme"], [
    ["ch01-01-installation.html", ["Command Line Notation", "rustup", "Troubleshooting"]],
    ["ch01-02-hello-world.html", ["mkdir", "fn main()", "println!"]],
    ["ch01-03-hello-cargo.html", ["cargo --version", "Cargo.toml", "cargo build"]],
    ["ch03-01-variables-and-mutability.html", ["let x = 5", "Declaring Constants", "Shadowing"]],
    ["ch03-02-data-types.html", ["Scalar Types", "Integer Types", "Floating-Point Types"]],
  ]),
  ...site("holdout", "https://zh.javascript.info/", ["分享教程", "购买 PDF"], [
    ["intro", ["什么是 JavaScript", "脚本", "浏览器中的 JavaScript"]],
    ["variables", ["let message", "变量命名", "常量"]],
    ["types", ["BigInt", "String", "Boolean"]],
    ["array", ["new Array()", "push", "shift"]],
    ["map-set", ["new Map()", "Map 迭代", "Object.entries"]],
  ]),
  ...site("holdout", "https://www.postgresql.org/docs/current/", ["Skip to main content", "Other versions"], [
    ["tutorial-createdb.html", ["createdb mydb", "database", "command not found"]],
    ["tutorial-table.html", ["CREATE TABLE weather", "varchar", "CREATE TABLE cities"]],
    ["tutorial-populate.html", ["INSERT INTO weather", "INSERT INTO cities", "COPY"]],
    ["tutorial-select.html", ["SELECT * FROM weather", "ORDER BY", "DISTINCT"]],
    ["tutorial-join.html", ["JOIN cities", "weather.city", "LEFT OUTER JOIN"]],
  ]),
  ...site("holdout", "https://www.typescriptlang.org/docs/handbook/2/", ["Skip to main content", "Customize"], [
    ["everyday-types.html", ["The primitives", "noImplicitAny", "Type Annotations on Variables"]],
    ["narrowing.html", ["padLeft", "Truthiness narrowing", "Equality narrowing"]],
    ["functions.html", ["Function Type Expressions", "Call Signatures", "Construct Signatures"]],
    ["objects.html", ["Property Modifiers", "Optional Properties", "readonly Properties"]],
    ["generics.html", ["identity", "Generic Type Variables", "Generic Types"]],
  ]),
];
