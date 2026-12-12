/** 匿名访客的签名密钥：两段各 32 个字符，签名算法只看文件名。 */
export const visitorImages = {
  img_url: "https://i0.hdslb.com/bfs/wbi/" + "a".repeat(32) + ".png",
  sub_url: "https://i0.hdslb.com/bfs/wbi/" + "b".repeat(32) + ".png",
};

/**
 * 给测试用的上游 fetch 包一层：首页、spi、nav 像对匿名访客那样回应，
 * 其余请求交给 fetcher。
 */
export function withVisitor(fetcher) {
  return async (url, init) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "www.bilibili.com" && pathname === "/")
      return new Response("", {
        headers: { "set-cookie": "buvid3=visitor3; Path=/" },
      });
    if (pathname === "/x/frontend/finger/spi")
      return Response.json({ code: 0, data: { b_4: "visitor4" } });
    if (pathname === "/x/web-interface/nav")
      return Response.json({ code: -101, data: { wbi_img: visitorImages } });
    return fetcher(url, init);
  };
}
