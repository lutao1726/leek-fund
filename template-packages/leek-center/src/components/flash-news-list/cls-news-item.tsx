import type { NewsItemFunctionComponent } from '.';

const ClsNewsItem: NewsItemFunctionComponent = function ({ news }) {
  const { title, content, url } = news;
  return (
    <>
      {title && <div className="flash-news-title">{title}</div>}
      {content && content !== title && <div className="flash-news-summary">{content}</div>}
      {url && <a href={url}>财联社原文</a>}
    </>
  );
};

ClsNewsItem.filter = (filter) => filter.includes('telegraph');

export default ClsNewsItem;
