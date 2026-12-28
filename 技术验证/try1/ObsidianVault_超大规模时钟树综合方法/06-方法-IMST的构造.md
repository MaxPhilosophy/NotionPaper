---
论文: A Method for Synthesizing Ultra-Large-Scale Clock Trees
块编号: 06
章节: 2.1 IMST（前半）
页码: p.4–5
类型: 论文注解
tags:
  - 论文注解
  - IMST
  - 最小生成树
---

# 06 · 方法：用 k 近邻稀疏边集构造 IMST

## 原文

Traditional MST generation methods include algorithms such as Kruskal and Prim. Regardless of the algorithm used, they all need to traverse all nodes and store a significant amount of edge weight information. Taking Kruskal as an example, for node information involving 100,000 nodes, merely using the int type in C for storage would require approximately 20 GB of memory (considering additional data structures and overhead, this estimate can vary, but it illustrates the scale of the requirement). Moreover, the running time of such an approach would be prohibitively long. Thus, we employed the IMST technique, which does not compute and store all edges but only stores the nearby edges with smaller weights.

As shown in Figure 1, the specific content is to traverse all nodes, using each node as a starting point for scanning, scan the k nearest nodes to that point, and generate k sets of edge information. In essence, this part constitutes a k-nearest neighbor method.

Figure 1. With k = 7, the dashed lines represent the edges that Kruskal’s algorithm would need to compute, while the red lines depict the k sets of edges scanned using the k-nearest neighbors method. Note that the selection of nearest neighbors is based on Manhattan distance rather than the intuitive Euclidean distance. The red circle serves as the reference point for the k-nearest neighbors search, where the algorithm identifies the k closest data points to this centroid. The black circle represent candidate points in the search space.

The complete description of the IMST algorithm is presented as Algorithm 1 below:

For n nodes, this approach generates a total of kn sets of edge information, which are added to a set E to form an incomplete edge set Ek. After sorting Ek in ascending order, Kruskal’s edge addition method is applied to construct an incomplete minimum spanning tree. In the process of finding the nearest neighbor nodes, there are indeed many methods that can achieve logarithmic time complexity O(log n) for the search. One such method is the use of R-trees found in C++’s Boost library. However, R-trees are based on Euclidean distance for nearest neighbor search, but in the context of clock tree synthesis, the Manhattan distance better aligns with the actual physical constraints in a circuit layout. Thus, we adopted a quadtree-based nearest neighbor search technique. Quadtrees, as a type of spatial partition data structure, efficiently support k-nearest neighbor searches based on Manhattan distance by recursively dividing the plane into subregions. When combined with a priority queue algorithm, the search efficiency can be further optimized while ensuring accuracy, resulting in an overall time complexity of O(k log n), where k is the number of nearest neighbors and n is the number of nodes.

Algorithm 1. Incomplete Minimum Spanning Tree (IMST)
Input: A set of points P = {r1, r2, . . . , rn}, with the location (xri, yri) for point ri
Output: A minimum spanning tree (IMST) with edges EIMST
1: Create a graph G(P, E), where E = {e(ri, rj) | i, j ∈ {1, 2, . . . , n}, i ≠ j}
2: For each point ri ∈ P:
3:   Create an empty list neighbors to store the nearest neighbors of ri
4:   For each of the k nearest neighbors rj of ri:
5:     Calculate the Manhattan distance between ri and rj:
       d(ri, rj) = |xri − xrj| + |yri − yrj|
6:     Add the edge e(ri, rj, d(ri, rj)) to the list neighbors.
7:   End For
8:   Add these k edges to the edge set Ek
9: End For
10: Sort all edges in Ek in ascending order by weight.
11: Apply Kruskal’s algorithm to the sorted edge list Ek to generate the incomplete minimum spanning tree (IMST)
12: Return the set of edges EIMST, which forms the IMST of the point network

## 译文

传统的 MST 生成方法包括 Kruskal 和 Prim 等算法。无论采用哪种算法，它们都需要遍历所有节点，并存储大量边权信息。以 Kruskal 为例，对于涉及 10 万个节点的信息，仅使用 C 语言中的 int 类型进行存储，就大约需要 20 GB 内存（考虑到额外的数据结构与开销，这一估计可能有所变化，但足以说明所需规模）。此外，这类方法的运行时间会长得难以接受。因此，我们采用了 IMST 技术：它不计算和存储所有边，而只存储权重较小、距离较近的边。

如图 1 所示，具体做法是遍历所有节点，以每个节点为起点进行扫描，扫描离该点最近的 k 个节点，生成 k 组边信息。本质上，这一部分构成一种 k 近邻方法。

图 1. 当 k = 7 时，虚线表示 Kruskal 算法需要计算的边，红线则描绘使用 k 近邻方法扫描得到的 k 组边。注意，最近邻的选择基于曼哈顿距离，而非直觉上的欧几里得距离。红圈是 k 近邻搜索的参考点，算法在该点周围识别出距离最近的 k 个数据点。黑圈表示搜索空间中的候选点。

IMST 算法的完整描述如下方的算法 1：

对于 n 个节点，该方法总共生成 kn 组边信息，将它们加入集合 E 以形成不完全边集 Ek。对 Ek 按升序排序后，应用 Kruskal 的加边方法构建不完全最小生成树。在寻找最近邻节点的过程中，确实有许多方法可以实现对数时间复杂度 O(log n) 的搜索，例如使用 C++ Boost 库中的 R 树。然而，R 树基于欧几里得距离进行最近邻搜索，而在时钟树综合的语境下，曼哈顿距离更符合电路布局中的实际物理约束。因此，我们采用了基于四叉树的最近邻搜索技术。四叉树作为一种空间划分数据结构，通过递归地将平面划分为子区域，能够高效支持基于曼哈顿距离的 k 近邻搜索。结合优先队列算法后，可以在保证准确性的同时进一步优化搜索效率，使整体时间复杂度达到 O(k log n)，其中 k 是最近邻数量，n 是节点数量。

算法 1. 不完全最小生成树（IMST）
输入：点集 P = {r1, r2, . . . , rn}，其中点 ri 的位置为 (xri, yri)
输出：具有边集 EIMST 的最小生成树（IMST）
1: 创建图 G(P, E)，其中 E = {e(ri, rj) | i, j ∈ {1, 2, . . . , n}, i ≠ j}
2: 对每个点 ri ∈ P：
3:   创建一个空列表 neighbors，用于存储 ri 的最近邻
4:   对 ri 的 k 个最近邻 rj 中的每一个：
5:     计算 ri 与 rj 之间的曼哈顿距离：
       d(ri, rj) = |xri − xrj| + |yri − yrj|
6:     将边 e(ri, rj, d(ri, rj)) 加入列表 neighbors。
7:   结束循环
8:   将这 k 条边加入边集 Ek
9: 结束循环
10: 按权重升序对 Ek 中的所有边排序。
11: 对排序后的边列表 Ek 应用 Kruskal 算法，生成不完全最小生成树（IMST）
12: 返回边集 EIMST，它构成点网络的 IMST

## 文章脉络

> [!Important] 核心主干：全量 MST 的代价卡在“存下所有边”，所以 IMST 把完全图的边集换成每点仅保留 k 条最近邻边的稀疏边集，再在稀疏边集上跑 Kruskal。

传统 MST 算法的共同点不是某个具体实现，而是都必须先把所有点对之间的边权重纳入计算和存储。Kruskal 与 Prim 只是遍历方式不同，没有改变这个“全量边集”前提。于是当节点数达到 10 万，哪怕只用 C 的 int 存节点相关信息，保守估计也要约 20 GB 内存，运行时间同样难以承受。问题被定位在这里之后，改动方向就很清楚了：不再计算并存储所有边，只保留每个点周围权重较小的近邻边。

IMST 的具体构造分两步。第一步对每个点做 k 近邻扫描，生成 k 组边信息，总计 kn 条候选边，汇成不完全边集 Ek；第二步对 Ek 升序排序，再按 Kruskal 的加边方式构建生成树。为了让近邻搜索既快又符合电路布局，作者没有采用基于欧几里得距离的 R 树，而是采用基于曼哈顿距离的四叉树搜索，并结合优先队列，把整体搜索复杂度压到 O(k log n)。算法 1 把上述过程固定为“建图—逐点找 k 近邻—收集 Ek—排序—Kruskal”的流程。

## AI 语料学习批注

> [!Note] AI 语料学习批注
>
> **1. 核心支点：先拆掉隐含前提，再谈优化**
>
> - **引用**：“无论采用哪种算法，它们都需要遍历所有节点，并存储大量边权信息。”
> - **习得要点**：讲解算法改进时，先指出原方法共享的隐含前提，读者才能理解为什么改变“边集”比微调遍历顺序更根本。此处被替换的正是“全量边集”这一前提。
>
> **2. 符号与步骤归位：让算法 1 的每一步挂在动作链上**
>
> - **引用**：“对每个点做 k 近邻扫描，生成 k 组边信息……汇成 Ek……按 Kruskal 的加边方式构建生成树。”
> - **习得要点**：遇到长伪代码，不逐行复述，而是把变量 Ek、排序、Kruskal 分别挂到“稀疏化—排序—建树”三个阶段中，保留关键公式 $d(r_i,r_j)=|x_{r_i}-x_{r_j}|+|y_{r_i}-y_{r_j}|$。
>
> **3. 工程细节：距离度量的选择不是装饰**
>
> - **引用**：“R 树基于欧几里得距离……而在时钟树综合的语境下，曼哈顿距离更符合电路布局中的实际物理约束。”
> - **习得要点**：技术选型要说明“为何不是那个更常见的选择”。保留曼哈顿距离与四叉树、优先队列的关系，避免把复杂度 O(k log n) 写成无来源的结论。
